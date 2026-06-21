import { dirname, isAbsolute, join, resolve } from "node:path";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import {
  createTask,
  deleteTask,
  getTask,
  listTasks,
  updateTask,
} from "../db/tasks";
import {
  getMatrixRunWithCells,
  getRun,
  listMatrixRuns,
} from "../db/runs";
import { listSegments } from "../db/segments";
import { listEvents } from "../db/events";
import { refineTask } from "../refiner/refine";
import type { AppState } from "../state/app";
import { launchMatrixRun } from "../orchestrator/launch";
import { estimateMatrix } from "../estimator";

const DEFAULT_JUDGE_TEMPLATE = `I want you to score an AI coding agent's run.

Task: {task_name}
Prompt:
{task_prompt}

Test command: \`{test_command}\`
Tests: {test_status}

Run artifacts at: {run_path}/
  - workdir/        — final state of the agent's working tree
  - workdir.diff    — git diff vs. base commit
  - transcript.md   — full agent transcript
  - test.log        — test output
  - events.jsonl    — structured event stream
  - meta.json       — harness, model, provider, usage, durations

Please:
  1. Read the transcript and diff.
  2. Score 1–5 on (a) solution quality, (b) diff minimality, (c) agent efficiency.
  3. Flag concerning patterns (hallucinated APIs, needless refactors, skipped tests).`;
import {
  createProvider,
  deleteProvider,
  getProvider,
  listProviders,
  updateProvider,
  type ProviderKind,
} from "../db/providers";
import {
  addProviderModels,
  listAllProviderModels,
  removeProviderModel,
  updateProviderModel,
  type AddProviderModelInput,
} from "../db/providerModels";
import {
  PROVIDER_KIND_META,
  requiresBaseUrl,
  requiresCredentials,
} from "../providers/kinds";
import { fetchOpenRouterCatalog } from "../providers/openrouter";
import {
  detectClaudeSubscription,
  detectCodexSubscription,
} from "../providers/detectSubscription";
import { getSetting, putSetting } from "../db/appSettings";
import { addRecent, listRecent } from "../db/recents";
import { deletePin, listPins, setPin } from "../db/routePins";

interface JsonInit extends ResponseInit {
  status?: number;
}
function json(body: unknown, init: JsonInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    status: init.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

function notFound(): Response {
  return json({ error: "not found" }, { status: 404 });
}

function badRequest(message: string): Response {
  return json({ error: message }, { status: 400 });
}

async function readBody<T>(req: Request): Promise<T> {
  return (await req.json()) as T;
}

export async function handleRequest(
  app: AppState,
  req: Request,
): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;

  if (path === "/api/health") return json({ ok: true });

  // Tasks
  if (path === "/api/tasks" && method === "GET") {
    return json(listTasks(app.db));
  }
  if (path === "/api/tasks" && method === "POST") {
    const body = await readBody<{
      name: string;
      prompt: string;
      baseRepo?: string | null;
      baseCommit?: string | null;
      testCommand?: string | null;
      timeBudgetS?: number;
      judgeEnabled?: boolean;
    }>(req);
    if (!body?.name || !body?.prompt) {
      return badRequest("name and prompt required");
    }
    const id = createTask(app.db, {
      name: body.name,
      prompt: body.prompt,
      baseRepo: body.baseRepo ?? null,
      baseCommit: body.baseCommit ?? null,
      testCommand: body.testCommand ?? null,
      timeBudgetS: body.timeBudgetS ?? 600,
      judgeEnabled: !!body.judgeEnabled,
    });
    return json(getTask(app.db, id));
  }
  if (path === "/api/tasks/refine" && method === "POST") {
    const body = await readBody<{ draft: string }>(req);
    if (!body?.draft) return badRequest("draft required");
    try {
      const refined = await refineTask({ draft: body.draft });
      return json(refined);
    } catch (e) {
      return json(
        {
          error: (e as Error).message,
          raw: (e as { raw?: string }).raw ?? null,
        },
        { status: 422 },
      );
    }
  }
  const taskMatch = path.match(/^\/api\/tasks\/([^/]+)$/);
  if (taskMatch) {
    const id = taskMatch[1];
    if (method === "GET") {
      const t = getTask(app.db, id);
      return t ? json(t) : notFound();
    }
    if (method === "PATCH") {
      const body = await readBody<Partial<{
        name: string;
        prompt: string;
        baseRepo: string | null;
        baseCommit: string | null;
        testCommand: string | null;
        timeBudgetS: number;
        judgeEnabled: boolean;
      }>>(req);
      updateTask(app.db, id, body);
      return json(getTask(app.db, id));
    }
    if (method === "DELETE") {
      deleteTask(app.db, id);
      return json({ ok: true });
    }
  }

  // Filesystem browse (directory picker)
  if (path === "/api/fs/browse" && method === "GET") {
    const reqPath = url.searchParams.get("path");
    const showHidden = url.searchParams.get("showHidden") === "1";
    const target = reqPath && reqPath.length > 0 ? reqPath : homedir();
    if (!isAbsolute(target)) {
      return badRequest("path must be absolute");
    }
    const resolved = resolve(target);
    let stat;
    try {
      stat = statSync(resolved);
    } catch {
      return badRequest(`path does not exist: ${resolved}`);
    }
    if (!stat.isDirectory()) {
      return badRequest(`not a directory: ${resolved}`);
    }
    let entries: { name: string; isGitRepo: boolean }[];
    try {
      entries = readdirSync(resolved, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .filter((d) => showHidden || !d.name.startsWith("."))
        .map((d) => ({
          name: d.name,
          isGitRepo: existsSync(join(resolved, d.name, ".git")),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      return badRequest((e as Error).message);
    }
    const parent = dirname(resolved);
    return json({
      path: resolved,
      parent: parent === resolved ? null : parent,
      entries,
    });
  }

  // Git commits (commit dropdown)
  if (path === "/api/git/commits" && method === "GET") {
    const repo = url.searchParams.get("repo");
    if (!repo || !isAbsolute(repo)) {
      return badRequest("repo must be an absolute path");
    }
    const resolved = resolve(repo);
    if (!existsSync(join(resolved, ".git"))) {
      return badRequest("not a git repository");
    }
    const limit = clampInt(url.searchParams.get("limit"), 10, 1, 100);
    const offset = clampInt(
      url.searchParams.get("offset"),
      0,
      0,
      Number.MAX_SAFE_INTEGER,
    );
    try {
      return json(await listGitCommits(resolved, limit, offset));
    } catch (e) {
      return badRequest((e as Error).message);
    }
  }

  // Providers
  if (path === "/api/providers" && method === "GET") {
    return json({
      providers: listProviders(app.db),
      models: listAllProviderModels(app.db),
    });
  }
  if (path === "/api/providers" && method === "POST") {
    const body = await readBody<{
      name?: string;
      kind?: string;
      baseUrl?: string | null;
      apiKey?: string | null;
      apiKeyEnvRef?: string | null;
    }>(req);
    if (!body?.name || !body?.kind) {
      return badRequest("name and kind required");
    }
    if (!(body.kind in PROVIDER_KIND_META)) {
      return badRequest(`invalid kind: ${body.kind}`);
    }
    const kind = body.kind as ProviderKind;
    if (requiresBaseUrl(kind) && !body.baseUrl) {
      return badRequest(`kind ${kind} requires baseUrl`);
    }
    if (
      requiresCredentials(kind) &&
      !body.apiKey &&
      !body.apiKeyEnvRef
    ) {
      return badRequest(`kind ${kind} requires credentials (apiKey or apiKeyEnvRef)`);
    }
    const created = createProvider(app.db, {
      name: body.name,
      kind,
      baseUrl: body.baseUrl ?? null,
      apiKey: body.apiKey ?? null,
      apiKeyEnvRef: body.apiKeyEnvRef ?? null,
    });
    return json(created);
  }

  if (path === "/api/providers/openrouter/catalog" && method === "GET") {
    const providerId = url.searchParams.get("providerId");
    if (!providerId) return badRequest("providerId required");
    const provider = getProvider(app.db, providerId);
    if (!provider || provider.kind !== "openrouter") return notFound();
    const key = resolveProviderKey(provider);
    if (!key.ok) return badRequest(key.message);
    try {
      const catalog = await fetchOpenRouterCatalog(key.value);
      return json(catalog);
    } catch (e) {
      return json({ error: (e as Error).message }, { status: 502 });
    }
  }

  const providerById = path.match(/^\/api\/providers\/([^/]+)$/);
  if (providerById) {
    const id = providerById[1];
    if (method === "PATCH") {
      const existing = getProvider(app.db, id);
      if (!existing) return notFound();
      const body = await readBody<{
        name?: string;
        baseUrl?: string | null;
        apiKey?: string | null;
        apiKeyEnvRef?: string | null;
      }>(req);
      const updated = updateProvider(app.db, id, body);
      return json(updated);
    }
    if (method === "DELETE") {
      const existing = getProvider(app.db, id);
      if (!existing) return notFound();
      deleteProvider(app.db, id);
      return json({ ok: true });
    }
  }

  const providerModels = path.match(/^\/api\/providers\/([^/]+)\/models$/);
  if (providerModels && method === "POST") {
    const id = providerModels[1];
    if (!getProvider(app.db, id)) return notFound();
    const body = await readBody<{ models?: AddProviderModelInput[] }>(req);
    if (!Array.isArray(body?.models)) {
      return badRequest("models array required");
    }
    const added = addProviderModels(app.db, id, body.models);
    return json({ models: added });
  }

  const providerModelById = path.match(
    /^\/api\/providers\/([^/]+)\/models\/(.+)$/,
  );
  if (providerModelById && method === "PUT") {
    const [, id, encodedModelId] = providerModelById;
    if (!getProvider(app.db, id)) return notFound();
    const modelId = decodeURIComponent(encodedModelId);
    const body = await readBody<Partial<AddProviderModelInput>>(req);
    const updated = updateProviderModel(app.db, id, modelId, body.effort, body);
    if (!updated) return notFound();
    return json(updated);
  }
  if (providerModelById && method === "DELETE") {
    const [, id, encodedModelId] = providerModelById;
    if (!getProvider(app.db, id)) return notFound();
    const modelId = decodeURIComponent(encodedModelId);
    const effortParam = url.searchParams.get("effort");
    removeProviderModel(
      app.db,
      id,
      modelId,
      effortParam !== null ? effortParam : undefined,
    );
    return json({ ok: true });
  }

  const providerProbe = path.match(/^\/api\/providers\/([^/]+)\/probe$/);
  if (providerProbe && method === "POST") {
    const id = providerProbe[1];
    const provider = getProvider(app.db, id);
    if (!provider) return notFound();
    const result = await probeProvider(provider);
    return json(result);
  }

  // Subscriptions
  if (path === "/api/subscriptions/status" && method === "GET") {
    const harness = url.searchParams.get("harness");
    if (harness === "claude_code") {
      return json(detectClaudeSubscription());
    }
    if (harness === "codex") {
      return json(detectCodexSubscription());
    }
    return badRequest("harness must be claude_code or codex");
  }

  // Settings
  if (path === "/api/settings/judge" && method === "GET") {
    return json({ template: getSetting(app.db, "judge_template") || DEFAULT_JUDGE_TEMPLATE });
  }
  if (path === "/api/settings/judge" && method === "PUT") {
    const body = await readBody<{ template?: string }>(req);
    if (typeof body?.template !== "string") {
      return badRequest("template required");
    }
    putSetting(app.db, "judge_template", body.template);
    return json({ ok: true });
  }

  // Skills
  if (path === "/api/skills" && method === "GET") {
    app.reloadSkills();
    return json(app.skills);
  }

  // Runs (matrix-level list)
  if (path === "/api/runs" && method === "GET") {
    return json(listMatrixRuns(app.db));
  }
  if (path === "/api/runs/estimate" && method === "POST") {
    const body = await readBody<{
      cells?: Array<{
        harness?: string;
        providerId?: string;
        modelId?: string;
      }>;
    }>(req);
    if (!Array.isArray(body?.cells)) {
      return badRequest("cells array required");
    }
    const triples = body.cells
      .filter(
        (c): c is { harness: string; providerId: string; modelId: string; effort?: string } =>
          typeof c?.harness === "string" &&
          typeof c?.providerId === "string" &&
          typeof c?.modelId === "string",
      )
      .map((c) => ({
        harness: c.harness,
        providerId: c.providerId,
        modelId: c.modelId,
        effort: c.effort,
      }));
    return json(estimateMatrix(app.db, triples));
  }

  if (path === "/api/runs/launch" && method === "POST") {
    const body = await readBody<{
      taskId: string;
      matrix: Array<{
        harness: "claude_code" | "codex";
        providerId: string;
        modelId: string;
        effort?: string;
      }>;
      skillIds?: string[];
      concurrency?: number;
    }>(req);
    if (!body?.taskId || !Array.isArray(body.matrix)) {
      return badRequest("taskId and matrix required");
    }
    try {
      const result = launchMatrixRun(app, {
        taskId: body.taskId,
        matrix: body.matrix,
        skillIds: body.skillIds ?? [],
        concurrency: body.concurrency ?? Math.min(body.matrix.length, 16),
      });
      return json(result);
    } catch (e) {
      return badRequest((e as Error).message);
    }
  }

  const matrixCancel = path.match(/^\/api\/runs\/([^/]+)\/cancel$/);
  if (matrixCancel && method === "POST") {
    const matrixId = matrixCancel[1];
    const active = app.active.get(matrixId);
    if (!active) return notFound();
    active.handle.cancel();
    return json({ ok: true });
  }

  const matrixBroadcast = path.match(/^\/api\/runs\/([^/]+)\/broadcast$/);
  if (matrixBroadcast && method === "POST") {
    const matrixId = matrixBroadcast[1];
    const active = app.active.get(matrixId);
    if (!active) return notFound();
    const body = await readBody<{
      text: string;
      mode?: "wait" | "immediate";
    }>(req);
    if (!body?.text) return badRequest("text required");
    await active.broadcast.broadcast({
      text: body.text,
      mode: body.mode ?? "wait",
    });
    return json({ ok: true });
  }

  const matrixDetail = path.match(/^\/api\/runs\/([^/]+)$/);
  if (matrixDetail && method === "GET") {
    const matrixId = matrixDetail[1];
    const result = getMatrixRunWithCells(app.db, matrixId);
    return result ? json(result) : notFound();
  }

  const runMessage = path.match(
    /^\/api\/runs\/([^/]+)\/([^/]+)\/message$/,
  );
  if (runMessage && method === "POST") {
    const [, matrixId, runId] = runMessage;
    const active = app.active.get(matrixId);
    if (!active) return notFound();
    const body = await readBody<{ text: string }>(req);
    if (!body?.text) return badRequest("text required");
    // For per-session message, route through broadcast register's inject map
    // by making a single-target broadcast in immediate mode after temporarily
    // reducing the target set. Simpler: call the registered injector directly
    // via the broadcast queue's internal interface — but to keep types clean,
    // reuse broadcast immediate by checking that this runId is the target.
    const ok = await deliverPerSession(active.broadcast, runId, body.text);
    return ok
      ? json({ ok: true })
      : json({ error: "session not active" }, { status: 409 });
  }

  const judgePrompt = path.match(
    /^\/api\/runs\/([^/]+)\/([^/]+)\/judge-prompt$/,
  );
  if (judgePrompt && method === "GET") {
    const [, matrixId, runId] = judgePrompt;
    const run = getRun(app.db, runId);
    if (!run || run.matrixRunId !== matrixId) return notFound();
    const m = getMatrixRunWithCells(app.db, matrixId);
    if (!m) return notFound();
    const task = getTask(app.db, m.matrixRun.taskId);
    if (!task) return notFound();
    const runDir = join(app.runsRoot, runId);
    const tmpl = (getSetting(app.db, "judge_template") || DEFAULT_JUDGE_TEMPLATE)
      .replace("{task_name}", task.name)
      .replace("{task_prompt}", task.prompt)
      .replace("{test_command}", task.testCommand ?? "")
      .replace(
        "{test_status}",
        run.testsPassed == null
          ? "n/a"
          : run.testsPassed
            ? "passed"
            : "failed",
      )
      .replace("{run_path}", runDir);
    return json({ prompt: tmpl });
  }

  const runJudge = path.match(/^\/api\/runs\/([^/]+)\/([^/]+)\/judge$/);
  if (runJudge && method === "POST") {
    const [, matrixId, runId] = runJudge;
    const run = getRun(app.db, runId);
    if (!run || run.matrixRunId !== matrixId) return notFound();
    const body = await readBody<{ score: number; notes: string }>(req);
    app.db.run(
      "UPDATE runs SET judge_score = ?, judge_notes = ? WHERE id = ?",
      [body.score, body.notes ?? "", runId],
    );
    return json({ ok: true });
  }

  const runDetail = path.match(/^\/api\/runs\/([^/]+)\/([^/]+)$/);
  if (runDetail && method === "GET") {
    const [, matrixId, runId] = runDetail;
    const run = getRun(app.db, runId);
    if (!run || run.matrixRunId !== matrixId) return notFound();
    const segments = listSegments(app.db, runId);
    const events = listEvents(app.db, runId);
    const runDir = join(app.runsRoot, runId);
    const diffPath = join(runDir, "workdir.diff");
    const metaPath = join(runDir, "meta.json");
    const testLogPath = join(runDir, "test.log");
    return json({
      run,
      segments,
      events,
      diff: existsSync(diffPath)
        ? readFileSync(diffPath, "utf-8")
        : null,
      meta: existsSync(metaPath)
        ? JSON.parse(readFileSync(metaPath, "utf-8"))
        : null,
      testLog: existsSync(testLogPath)
        ? readFileSync(testLogPath, "utf-8")
        : null,
    });
  }

  if (path === "/api/recents" && method === "GET") {
    return json({ models: listRecent(app.db) });
  }

  if (path === "/api/recents" && method === "POST") {
    const body = await readBody<{ modelName?: string }>(req);
    if (!body?.modelName) return badRequest("modelName required");
    addRecent(app.db, body.modelName);
    return json({ ok: true });
  }

  if (path === "/api/route-pins" && method === "GET") {
    return json({ pins: listPins(app.db) });
  }

  const routePin = path.match(/^\/api\/route-pins\/(.+)\/(.+)$/);
  if (routePin && method === "PUT") {
    const modelName = decodeURIComponent(routePin[1]);
    const harness = decodeURIComponent(routePin[2]);
    const body = await readBody<{ routeId?: string }>(req);
    if (!body?.routeId) return badRequest("routeId required");
    setPin(app.db, modelName, harness, body.routeId);
    return json({ ok: true });
  }

  if (routePin && method === "DELETE") {
    const modelName = decodeURIComponent(routePin[1]);
    const harness = decodeURIComponent(routePin[2]);
    deletePin(app.db, modelName, harness);
    return json({ ok: true });
  }

  return notFound();
}

function clampInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw == null) return fallback;
  const n = parseInt(raw, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

interface CommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
  body: string;
  authorDate: string;
  ageSeconds: number;
}

// Lists recent commits via `git log`. The format packs five fields per commit
// separated by NUL (%x00); -z separates the commits themselves with NUL. Both
// are safe against newlines/tabs in subjects and bodies. Requests limit+1 rows
// so hasMore is known without a second count query.
async function listGitCommits(
  repo: string,
  limit: number,
  offset: number,
): Promise<{ commits: CommitSummary[]; hasMore: boolean }> {
  const proc = Bun.spawn(
    [
      "git",
      "log",
      `--skip=${offset}`,
      "-n",
      String(limit + 1),
      "-z",
      "--format=%H%x00%h%x00%s%x00%b%x00%aI",
    ],
    { cwd: repo, stdout: "pipe", stderr: "pipe" },
  );
  const code = await proc.exited;
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  if (code !== 0) {
    if (/does not have any commits yet/.test(stderr)) {
      return { commits: [], hasMore: false };
    }
    throw new Error(`git log failed: ${stderr.trim() || `exit ${code}`}`);
  }
  const raw = stdout.endsWith("\0") ? stdout.slice(0, -1) : stdout;
  const tokens = raw.length === 0 ? [] : raw.split("\0");
  const commits: CommitSummary[] = [];
  for (let i = 0; i + 5 <= tokens.length; i += 5) {
    const [sha, shortSha, subject, body, authorDate] = tokens.slice(i, i + 5);
    commits.push({
      sha,
      shortSha,
      subject,
      body: body.trim(),
      authorDate,
      ageSeconds: Math.max(
        0,
        Math.round((Date.now() - Date.parse(authorDate)) / 1000),
      ),
    });
  }
  return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
}

async function deliverPerSession(
  broadcast: import("../orchestrator/broadcast").BroadcastQueue,
  runId: string,
  text: string,
): Promise<boolean> {
  // BroadcastQueue tracks registrations privately. Per-session inject is a
  // narrow slice over its targets. Implement here by snapshotting the
  // single-session list and calling immediate-mode broadcast restricted to
  // the requested run.
  const inject = (broadcast as unknown as {
    sessions: Map<string, (text: string) => Promise<void>>;
  }).sessions.get(runId);
  if (!inject) return false;
  await inject(text);
  return true;
}

interface ProbeResult {
  ok: boolean;
  message: string;
  modelCount?: number;
  installed?: boolean;
  authenticated?: boolean;
  version?: string;
}

async function probeProvider(
  provider: import("../db/providers").Provider,
): Promise<ProbeResult> {
  switch (provider.kind) {
    case "openrouter": {
      const key = resolveProviderKey(provider);
      if (!key.ok) return { ok: false, message: key.message };
      try {
        const cat = await fetchOpenRouterCatalog(key.value);
        return {
          ok: true,
          message: "ok",
          modelCount: cat.data.length,
        };
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    }
    case "claude_subscription": {
      const s = detectClaudeSubscription();
      return {
        ok: s.installed && s.authenticated,
        message:
          !s.installed
            ? "claude CLI not on PATH"
            : !s.authenticated
              ? "claude CLI not authenticated (run `claude login`)"
              : "ok",
        installed: s.installed,
        authenticated: s.authenticated,
        version: s.version,
      };
    }
    case "codex_subscription": {
      const s = detectCodexSubscription();
      return {
        ok: s.installed && s.authenticated,
        message:
          !s.installed
            ? "codex CLI not on PATH"
            : !s.authenticated
              ? "codex CLI not authenticated (run `codex login`)"
              : "ok",
        installed: s.installed,
        authenticated: s.authenticated,
        version: s.version,
      };
    }
    case "anthropic_api_direct":
    case "openai_api_direct": {
      const key = resolveProviderKey(provider);
      return key.ok
        ? { ok: true, message: "credentials present" }
        : { ok: false, message: key.message };
    }
    case "custom_anthropic_compat":
    case "custom_openai_compat": {
      if (!provider.baseUrl) {
        return { ok: false, message: "baseUrl missing" };
      }
      try {
        new URL(provider.baseUrl);
      } catch {
        return { ok: false, message: `invalid base url: ${provider.baseUrl}` };
      }
      const key = resolveProviderKey(provider);
      return key.ok
        ? { ok: true, message: "credentials present and base url valid" }
        : { ok: false, message: key.message };
    }
  }
}

function resolveProviderKey(
  provider: import("../db/providers").Provider,
): { ok: true; value: string } | { ok: false; message: string } {
  if (provider.apiKey) return { ok: true, value: provider.apiKey };
  if (provider.apiKeyEnvRef) {
    const v = process.env[provider.apiKeyEnvRef];
    if (!v) {
      return {
        ok: false,
        message: `env var ${provider.apiKeyEnvRef} is not set in the server environment`,
      };
    }
    return { ok: true, value: v };
  }
  return { ok: false, message: "no credentials configured" };
}
