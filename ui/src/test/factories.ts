import type { NormalizedEvent, Run, MatrixRun } from "../types/shared";

let _seq = 0;
function uid(prefix: string): string {
  return `${prefix}_${String(_seq++).padStart(8, "0")}`;
}

export interface MockRunOptions {
  /** Number of turns to simulate. Default 4. */
  turns?: number;
  /** Spread in seconds over which events occur. Default 20. */
  spreadS?: number;
  /** Base timestamp (ms). Default = now - spreadS. */
  baseTs?: number;
  /** Whether to include a segment_end. Default true. */
  withSegmentEnd?: boolean;
  /** Whether to include a run_end. Default true. */
  withRunEnd?: boolean;
  /** Exit code for run_end. Default 0. */
  exitCode?: number;
}

/**
 * Build a realistic NormalizedEvent[] simulating a single-segment Claude Code run.
 * The sequence is: session_init → segment_start → (turn_start + text + tool_call +
 * tool_result + usage)*N → segment_end → run_end.
 *
 * Spread controls how events distribute across time. Larger spread means fewer events
 * per bucket, which helps test sparkline fill patterns.
 */
export function mockRunEvents(opts: MockRunOptions = {}): NormalizedEvent[] {
  const {
    turns = 4,
    spreadS = 20,
    baseTs = Date.now() - spreadS * 1000,
    withSegmentEnd = true,
    withRunEnd = true,
    exitCode = 0,
  } = opts;

  const sessionId = uid("sess");
  const events: NormalizedEvent[] = [];
  const stepMs = (spreadS * 1000) / Math.max(1, turns * 5);

  let t = baseTs;

  const tick = (offsetMs = 0): number => {
    t += stepMs + offsetMs;
    return t;
  };

  events.push({ t: "session_init", sessionId, ts: tick() });

  events.push({
    t: "segment_start",
    seq: 1,
    kind: "initial",
    message: "Implement the feature as described",
    ts: tick(),
  });

  for (let turn = 1; turn <= turns; turn++) {
    events.push({ t: "turn_start", turn, ts: tick() });

    // Alternate between reading and editing
    if (turn === 1) {
      events.push({
        t: "assistant_text",
        turn,
        textDelta: "Let me read the relevant files first.",
        ts: tick(),
      });
      events.push({
        t: "tool_call",
        turn,
        toolName: "Read",
        argsPreview: "src/foo.ts",
        ts: tick(),
      });
      events.push({
        t: "tool_result",
        turn,
        toolName: "Read",
        ok: true,
        durationMs: 120,
        ts: tick(),
      });
      events.push({
        t: "usage",
        input: 1200,
        output: 45,
        cacheRead: 200,
        cacheWrite: 0,
        costUsd: 0.004,
        ts: tick(),
      });
    } else if (turn === 2) {
      events.push({
        t: "skill_invoked",
        skillName: "superpowers:test-driven-development",
        ts: tick(),
      });
      events.push({
        t: "assistant_text",
        turn,
        textDelta: "Now I'll write the implementation.\nThis may take a moment.",
        ts: tick(),
      });
      events.push({
        t: "tool_call",
        turn,
        toolName: "Edit",
        argsPreview: "src/foo.ts",
        ts: tick(),
      });
      events.push({
        t: "tool_result",
        turn,
        toolName: "Edit",
        ok: true,
        durationMs: 85,
        ts: tick(),
      });
      events.push({
        t: "usage",
        input: 800,
        output: 90,
        cacheRead: 100,
        cacheWrite: 50,
        costUsd: 0.003,
        ts: tick(),
      });
    } else if (turn === turns) {
      events.push({
        t: "assistant_text",
        turn,
        textDelta: "Let me run the tests to verify.",
        ts: tick(),
      });
      events.push({
        t: "tool_call",
        turn,
        toolName: "Bash",
        argsPreview: "bun test",
        ts: tick(),
      });
      events.push({
        t: "tool_result",
        turn,
        toolName: "Bash",
        ok: true,
        durationMs: 3200,
        ts: tick(),
      });
      events.push({
        t: "usage",
        input: 600,
        output: 55,
        cacheRead: 50,
        cacheWrite: 30,
        costUsd: 0.002,
        ts: tick(),
      });
    } else {
      events.push({
        t: "assistant_text",
        turn,
        textDelta: `Continuing work on turn ${turn}.`,
        ts: tick(),
      });
      events.push({
        t: "tool_call",
        turn,
        toolName: "Grep",
        argsPreview: "someFunction",
        ts: tick(),
      });
      events.push({
        t: "tool_result",
        turn,
        toolName: "Grep",
        ok: true,
        durationMs: 90,
        ts: tick(),
      });
      events.push({
        t: "usage",
        input: 400,
        output: 60,
        cacheRead: 0,
        cacheWrite: 0,
        ts: tick(),
      });
    }
  }

  if (withSegmentEnd) {
    events.push({ t: "segment_end", seq: 1, ts: tick() });
  }

  if (withRunEnd) {
    events.push({ t: "run_end", exitCode, ts: tick() });
  }

  return events;
}

/**
 * Build a stubbed Run object matching the UI Run type, suitable for passing to
 * SessionCard or other components.
 */
export function mockRun(overrides: Partial<Run> = {}): Run {
  const id = uid("run");
  const matrixRunId = uid("mx");
  return {
    id,
    matrixRunId,
    harness: "claude_code",
    providerId: uid("prov"),
    modelId: uid("model"),
    effort: "medium",
    worktreePath: `/tmp/b3-worktrees/${id}`,
    sessionId: uid("sess"),
    status: "passed",
    startedAt: new Date(Date.now() - 60_000).toISOString(),
    completedAt: new Date().toISOString(),
    exitCode: 0,
    testsPassed: 3,
    inputTokens: 3000,
    outputTokens: 250,
    cacheReadTokens: 350,
    cacheWriteTokens: 80,
    costUsd: 0.009,
    turns: 4,
    judgeScore: null,
    judgeNotes: null,
    ...overrides,
  };
}

/** Build a stubbed MatrixRun. */
export function mockMatrixRun(overrides: Partial<MatrixRun> = {}): MatrixRun {
  return {
    id: uid("mx"),
    taskId: uid("task"),
    skillIds: [],
    concurrency: 1,
    startedAt: new Date(Date.now() - 90_000).toISOString(),
    completedAt: null,
    status: "running",
    ...overrides,
  };
}
