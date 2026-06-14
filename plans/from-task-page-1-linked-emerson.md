# Plan: Directory picker + commit dropdown on Task editor

## Context

The TaskEditor (`ui/src/components/TaskEditor.tsx:98-120`) currently exposes `baseRepo` and `baseCommit` as plain text inputs. Users must hand-type both a filesystem path and a commit SHA, which is error-prone and slow. We want:

1. **`baseRepo`** — keep the typeable input, but add a "browse" button next to it that opens an in-app directory picker. (Browsers cannot trigger the OS file picker for a server-readable absolute path; for a local-only tool the standard pattern is a server-driven folder browser. The chosen path is filled back into the same text input.)
2. **`baseCommit`** — keep the typeable input, but make it a combobox: a dropdown showing the last 10 commits (sha · subject · truncated body · age) for the currently entered `baseRepo`, with a "load 10 more" row at the bottom that pages further back. Prefetch the first 10 commits as soon as a valid `baseRepo` is entered/selected so the dropdown opens instantly; fall back to fetch-on-open if the prefetch hasn't completed or failed.

This complements the existing worktree flow (`server/src/worktree/manager.ts:38-78`), which already requires `baseCommit` whenever `baseRepo` is set.

---

## Files to modify / create

### New server endpoints (`server/src/api/routes.ts`)

Add two read-only endpoints near the existing task routes (line ~176):

1. **`GET /api/fs/browse?path=<absPath>`** — list immediate subdirectories of `path`. Returns:
   ```ts
   { path: string; parent: string | null; entries: { name: string; isGitRepo: boolean }[] }
   ```
   - Default `path` to `os.homedir()` when omitted.
   - Reject non-absolute paths and paths that don't resolve. Hide dotfiles by default; expose a `?showHidden=1` flag.
   - `isGitRepo` is `true` if `<entry>/.git` exists (so the picker can badge them).

2. **`GET /api/git/commits?repo=<absPath>&limit=<n>&offset=<m>`** — list recent commits via `git log`. Returns:
   ```ts
   { commits: { sha: string; shortSha: string; subject: string; body: string; authorDate: string; ageSeconds: number }[]; hasMore: boolean }
   ```
   - `limit` defaults to 10, max 100. `offset` defaults to 0 (used for "load 10 more" pagination via `git log --skip=<offset>`).
   - `hasMore`: implementation requests `limit + 1` rows internally, returns the first `limit`, and sets `hasMore = (rows.length > limit)`. Cheap and avoids a second `rev-list --count` call.
   - Implementation: reuse the `Bun.spawn` pattern from `server/src/worktree/manager.ts:18-36` (extract a small helper or inline it). Run `git log --skip=<offset> -n <limit+1> -z --format=%H%x00%h%x00%s%x00%b%x00%aI` from `repo`. The outer `-z` separates records with NUL; the inner `%x00` separates fields within a record — both are safe against newlines/tabs in commit bodies. Validate the path is a directory containing `.git` before spawning to give a clean 400 instead of a `git` error.
   - Compute `ageSeconds = (Date.now() - Date.parse(authorDate)) / 1000` server-side.

Both endpoints return 400 on bad input, 200 with empty arrays on "no commits / empty dir" so the UI can render an empty state.

### UI: extract a directory-browser popover

**New component:** `ui/src/components/DirectoryBrowserPopover.tsx`

A modal (use existing `.modal` / `.modal-content` from `ui/src/styles/tasks.css:76-118`) with:
- Breadcrumb of the current path (clickable segments).
- "Up ↰" button → `parent`.
- Listing of subdirectories. Git repos are marked with a small badge.
- Footer: "Use this directory" (primary) + "Cancel" (secondary). Selecting calls back with the *current* path, not a child — the user navigates into the desired folder and confirms.

Uses `api.browseDir(path)` (added in `ui/src/api/client.ts`). Starts at `~` on first open. Remembers the last-browsed directory in component state across openings within the editor session.

### UI: extract a commit dropdown

**New component:** `ui/src/components/CommitDropdown.tsx`

Wraps the existing `baseCommit` `<input>` and adds a dropdown below it. Props:
```ts
{
  value: string;                       // current text in the input
  onChange: (v: string) => void;       // free-text edits
  commits: CommitSummary[] | null;     // null = not loaded
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  onOpen: () => void;                  // triggers initial fetch if commits is null
  onLoadMore: () => void;              // triggers paged fetch (offset = commits.length)
}
```

Behavior:
- Renders the text input + a chevron button. Clicking the chevron OR focusing the input opens the dropdown.
- Dropdown rows: `<sha mono> <subject>  <body-snippet muted>  <age right-aligned>` — laid out with flex; age column has `margin-left: auto`. Subject truncates with `text-overflow: ellipsis`; body snippet is at most ~60 chars + `…`.
- When `hasMore`, a final non-commit row "load 10 more" (styled like a row, slightly muted) calls `onLoadMore` without closing. While paging, it shows "loading…" and is disabled.
- Click commit row → `onChange(commit.sha)` and close.
- Loading: row showing "loading commits…". Error: row in the error-callout style (`tasks.css:144-152`). Empty: "no commits found".
- Keyboard: Esc closes; click-outside closes (mirror the pattern in `ProviderConfigPopover.tsx:50-63`).
- Does NOT filter the list by typed text (keep it simple; the input still accepts arbitrary SHAs).

### UI: hook them into `TaskEditor.tsx`

Replace the two simple inputs at lines 98-120 with:

```tsx
<div className="row">
  <div className="field">
    <label>base repo (path)</label>
    <div className="input-with-button">
      <input
        type="text"
        value={draft.baseRepo ?? ""}
        onChange={(e) => setDraft({ ...draft, baseRepo: e.target.value || null })}
        placeholder="(blank = empty git init)"
      />
      <button type="button" className="secondary" onClick={() => setShowBrowser(true)}>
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

{showBrowser && (
  <DirectoryBrowserPopover
    initialPath={draft.baseRepo || null}
    onClose={() => setShowBrowser(false)}
    onSelect={(p) => { setDraft({ ...draft, baseRepo: p }); setShowBrowser(false); }}
  />
)}
```

**Prefetch + pagination logic** (also in `TaskEditor.tsx`):

```ts
const PAGE = 10;
// Debounced prefetch of first page when baseRepo changes.
useEffect(() => {
  setCommits(null);
  setCommitsHasMore(false);
  setCommitsError(null);
  const repo = draft.baseRepo;
  if (!repo) return;
  const handle = setTimeout(() => {
    setCommitsLoading(true);
    api.listCommits(repo, PAGE, 0)
      .then((r) => { setCommits(r.commits); setCommitsHasMore(r.hasMore); })
      .catch((e) => setCommitsError(e.message))
      .finally(() => setCommitsLoading(false));
  }, 350);
  return () => clearTimeout(handle);
}, [draft.baseRepo]);

const loadMoreCommits = () => {
  const repo = draft.baseRepo;
  if (!repo || !commits || commitsLoadingMore) return;
  setCommitsLoadingMore(true);
  api.listCommits(repo, PAGE, commits.length)
    .then((r) => { setCommits([...commits, ...r.commits]); setCommitsHasMore(r.hasMore); })
    .catch((e) => setCommitsError(e.message))
    .finally(() => setCommitsLoadingMore(false));
};
```

`onOpen` in `CommitDropdown` retriggers the first-page fetch only when `commits === null && !loading` — so if the prefetch failed or the user opens before debounce fires, the dropdown still attempts a fresh load on click. This satisfies the "fall back to loading at dropdown click" requirement.

### UI: API client (`ui/src/api/client.ts`)

Add two methods alongside the existing ones (line ~44):

```ts
async browseDir(path?: string): Promise<BrowseDirResponse> { ... },
async listCommits(repo: string, limit = 10, offset = 0): Promise<{ commits: CommitSummary[]; hasMore: boolean }> { ... },
```

### UI: shared types (`ui/src/types/shared.ts`)

Add `CommitSummary` and `BrowseDirResponse` interfaces (the file is hand-mirrored per CLAUDE.md; server types live ad-hoc in the new endpoint code — no DB tables touched, so nothing to mirror from `server/src/db/*`).

### CSS (`ui/src/styles/tasks.css`)

Append:
- `.input-with-button` — flex row, input grows, button compact, gap 6px.
- `.commit-dropdown` — relative positioning wrapper.
- `.commit-dropdown-menu` — absolute, full width, `box-shadow: var(--shadow-dropdown)`, max-height 280px, overflow-y: auto, z-index above neighbors.
- `.commit-row` — flex, gap 10px, padding 6px 10px, hover bg `var(--bg-secondary)`, cursor pointer.
- `.commit-row .sha` — `font-family: var(--font-mono)`, color `var(--text-secondary)`.
- `.commit-row .subject` — truncates.
- `.commit-row .body` — `color: var(--text-muted)`, font-size 11px, truncates.
- `.commit-row .age` — `margin-left: auto`, color `var(--text-muted)`, font-size 11px, white-space nowrap.
- `.dir-browser` — reuses `.modal` / `.modal-content`; adds `.dir-breadcrumb`, `.dir-entry`, `.dir-entry.is-git`.

All colors via tokens (`--accent`, `--border`, `--text-muted`, `--shadow-dropdown`, etc.) per the visual-conventions section of CLAUDE.md.

---

## Reused utilities / patterns

- **`Bun.spawn` git runner** — `server/src/worktree/manager.ts:18-36`. Extract or inline.
- **Popover dismiss (click-outside + Esc)** — copy from `ProviderConfigPopover.tsx:50-63`.
- **Modal chrome** — existing `.modal` / `.modal-content` / `.modal-header` / `.modal-body` / `.modal-footer` in `tasks.css:76-118`.
- **Error callout** — existing `.refiner-error` formula in `tasks.css:144-165`.
- **Input/button styling** — existing `shell.css` `.primary` / `.secondary` and global `input[type="text"]` rules.

---

## Verification

End-to-end manual check (run from repo root):

```bash
bun install
bun dev
```

Open `http://localhost:6767`, go to Tasks → New:

1. **Directory picker**
   - Click "browse…" next to base repo. Modal opens at `~`.
   - Breadcrumb shows path; click segments to jump back.
   - Sub-dirs that contain `.git` are badged.
   - Click "Use this directory" — modal closes, input is populated.
2. **Commit dropdown — prefetch path**
   - After ~350ms the dropdown chevron lights up (no "loading" if prefetch beat the click).
   - Click chevron / focus input — list shows up to 10 commits with sha · subject · body snippet · age right-aligned.
   - Click "load 10 more" — list grows by 10, scroll position retained. Repeat until `hasMore` is false (the row disappears).
   - Click a commit row — `baseCommit` input filled with the full SHA.
3. **Commit dropdown — fallback path**
   - Enter a path with no `.git`. Dropdown opens, shows error callout ("not a git repository").
   - Type a valid path but immediately open the dropdown before debounce — dropdown shows "loading commits…" then renders. Forcing a slow `git log` (huge repo) should still respond within a reasonable timeout.
4. **Keyboard / focus**
   - Esc closes both the picker modal and the commit dropdown.
   - Click outside closes the dropdown (modal stays open until Cancel/Use).
5. **Save** — submit the task; verify `baseRepo` and `baseCommit` round-trip via `GET /api/tasks/{id}`.

Server-side tests (no new test files required, but smoke from another terminal):

```bash
curl 'http://127.0.0.1:4477/api/fs/browse'                       # defaults to $HOME
curl 'http://127.0.0.1:4477/api/git/commits?repo=/home/user/b3&limit=10'         # first page
curl 'http://127.0.0.1:4477/api/git/commits?repo=/home/user/b3&limit=10&offset=10' # second page
```

Typecheck:
```bash
cd server && bunx --bun tsc --noEmit -p .
cd ui && bunx --bun tsc --noEmit -p .
```

Existing test suite (no new tests planned; both endpoints are thin shells over `git log` / `readdir`, and the UI components are presentation):
```bash
cd server && B3_SKIP_CLI_TESTS=1 bun test
```
