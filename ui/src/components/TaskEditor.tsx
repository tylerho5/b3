import { useEffect, useState } from "react";
import type { Task, TaskInput, CommitSummary } from "../types/shared";
import { api } from "../api/client";
import { CommitDropdown } from "./CommitDropdown";
import { DirectoryBrowserPopover } from "./DirectoryBrowserPopover";

const PAGE = 10;

export function TaskEditor({
  task,
  onSave,
  onDelete,
  onOpenRefiner,
  refinerNotes,
}: {
  task: Task | null;
  onSave: (input: TaskInput, id: string | null) => Promise<void>;
  onDelete: (id: string) => void;
  onOpenRefiner: () => void;
  refinerNotes: string | null;
}) {
  const [draft, setDraft] = useState<TaskInput>(emptyDraft());
  const [saving, setSaving] = useState(false);
  const [showBrowser, setShowBrowser] = useState(false);
  const [commits, setCommits] = useState<CommitSummary[] | null>(null);
  const [commitsHasMore, setCommitsHasMore] = useState(false);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commitsLoadingMore, setCommitsLoadingMore] = useState(false);
  const [commitsError, setCommitsError] = useState<string | null>(null);

  useEffect(() => {
    if (task) {
      setDraft({
        name: task.name,
        prompt: task.prompt,
        baseRepo: task.baseRepo,
        baseCommit: task.baseCommit,
        testCommand: task.testCommand,
        timeBudgetS: task.timeBudgetS,
        judgeEnabled: task.judgeEnabled,
      });
    } else {
      setDraft(emptyDraft());
    }
  }, [task]);

  // Debounced prefetch of the first commit page whenever baseRepo changes.
  useEffect(() => {
    setCommits(null);
    setCommitsHasMore(false);
    setCommitsError(null);
    const repo = draft.baseRepo;
    if (!repo) return;
    const handle = setTimeout(() => {
      setCommitsLoading(true);
      api
        .listCommits(repo, PAGE, 0)
        .then((r) => {
          setCommits(r.commits);
          setCommitsHasMore(r.hasMore);
        })
        .catch((e) => setCommitsError(e.message))
        .finally(() => setCommitsLoading(false));
    }, 350);
    return () => clearTimeout(handle);
  }, [draft.baseRepo]);

  const loadCommitsIfNeeded = () => {
    const repo = draft.baseRepo;
    if (!repo || commits !== null || commitsLoading) return;
    setCommitsLoading(true);
    setCommitsError(null);
    api
      .listCommits(repo, PAGE, 0)
      .then((r) => {
        setCommits(r.commits);
        setCommitsHasMore(r.hasMore);
      })
      .catch((e) => setCommitsError(e.message))
      .finally(() => setCommitsLoading(false));
  };

  const loadMoreCommits = () => {
    const repo = draft.baseRepo;
    if (!repo || !commits || commitsLoadingMore) return;
    setCommitsLoadingMore(true);
    api
      .listCommits(repo, PAGE, commits.length)
      .then((r) => {
        setCommits([...commits, ...r.commits]);
        setCommitsHasMore(r.hasMore);
      })
      .catch((e) => setCommitsError(e.message))
      .finally(() => setCommitsLoadingMore(false));
  };

  const save = async () => {
    if (!draft.name?.trim() || !draft.prompt?.trim()) return;
    setSaving(true);
    try {
      await onSave(draft, task?.id ?? null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="task-editor">
      <div className="task-editor-toolbar">
        <button
          type="button"
          className="secondary"
          onClick={onOpenRefiner}
        >
          ✨ refine with claude code
        </button>
        <div className="spacer" />
        {task && (
          <button
            type="button"
            className="danger"
            onClick={() => onDelete(task.id)}
          >
            delete
          </button>
        )}
        <button
          type="button"
          className="primary"
          onClick={save}
          disabled={saving}
        >
          {saving ? "saving…" : task ? "save" : "create"}
        </button>
      </div>

      {refinerNotes && (
        <div className="refiner-notes">✨ refiner notes: {refinerNotes}</div>
      )}

      <div className="field">
        <label>name</label>
        <input
          type="text"
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
      </div>

      <div className="field">
        <label>prompt</label>
        <textarea
          className="prompt"
          value={draft.prompt}
          onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
        />
      </div>

      <div className="row">
        <div className="field">
          <label>base repo (path)</label>
          <div className="input-with-button">
            <input
              type="text"
              value={draft.baseRepo ?? ""}
              onChange={(e) =>
                setDraft({ ...draft, baseRepo: e.target.value || null })
              }
              placeholder="(blank = empty git init)"
            />
            <button
              type="button"
              className="secondary"
              onClick={() => setShowBrowser(true)}
            >
              browse…
            </button>
          </div>
        </div>
        <div className="field">
          <label>base commit (sha)</label>
          <CommitDropdown
            value={draft.baseCommit ?? ""}
            onChange={(v) => setDraft({ ...draft, baseCommit: v || null })}
            commits={commits}
            hasMore={commitsHasMore}
            loading={commitsLoading}
            loadingMore={commitsLoadingMore}
            error={commitsError}
            onOpen={loadCommitsIfNeeded}
            onLoadMore={loadMoreCommits}
          />
        </div>
      </div>

      <div className="field">
        <label>test command</label>
        <input
          type="text"
          value={draft.testCommand ?? ""}
          onChange={(e) =>
            setDraft({ ...draft, testCommand: e.target.value || null })
          }
          placeholder="(blank = no test phase)"
        />
      </div>

      <div className="row">
        <div className="field">
          <label>time budget (s)</label>
          <input
            type="number"
            value={draft.timeBudgetS ?? 600}
            onChange={(e) =>
              setDraft({
                ...draft,
                timeBudgetS: Math.max(1, Number(e.target.value)),
              })
            }
          />
        </div>
        <div
          className="field"
          style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
        >
          <input
            type="checkbox"
            id="judge"
            checked={!!draft.judgeEnabled}
            onChange={(e) =>
              setDraft({ ...draft, judgeEnabled: e.target.checked })
            }
          />
          <label htmlFor="judge" style={{ marginBottom: 0 }}>
            enable judge prompt
          </label>
        </div>
      </div>

      {showBrowser && (
        <DirectoryBrowserPopover
          initialPath={draft.baseRepo || null}
          onClose={() => setShowBrowser(false)}
          onSelect={(p) => {
            setDraft({ ...draft, baseRepo: p });
            setShowBrowser(false);
          }}
        />
      )}
    </div>
  );
}

function emptyDraft(): TaskInput {
  return {
    name: "",
    prompt: "",
    baseRepo: null,
    baseCommit: null,
    testCommand: null,
    timeBudgetS: 600,
    judgeEnabled: false,
  };
}
