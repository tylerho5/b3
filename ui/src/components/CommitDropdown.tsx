import { useEffect, useRef, useState } from "react";
import type { CommitSummary } from "../types/shared";

interface Props {
  value: string;
  onChange: (v: string) => void;
  commits: CommitSummary[] | null;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  onOpen: () => void;
  onLoadMore: () => void;
}

export function CommitDropdown({
  value,
  onChange,
  commits,
  hasMore,
  loading,
  loadingMore,
  error,
  onOpen,
  onLoadMore,
}: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const openDropdown = () => {
    setOpen(true);
    onOpen();
  };

  const pick = (sha: string) => {
    onChange(sha);
    setOpen(false);
  };

  const showLoading = loading || (commits === null && !error);

  return (
    <div className="commit-dropdown" ref={wrapRef}>
      <div className="input-with-button">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={openDropdown}
          placeholder="(commit sha — pick from list or type)"
        />
        <button
          type="button"
          className="secondary commit-chevron"
          aria-label="show commits"
          onClick={() => (open ? setOpen(false) : openDropdown())}
        >
          ▾
        </button>
      </div>
      {open && (
        <div className="commit-dropdown-menu">
          {error ? (
            <div className="refiner-error">{error}</div>
          ) : showLoading ? (
            <div className="commit-msg">loading commits…</div>
          ) : commits && commits.length === 0 ? (
            <div className="commit-msg">no commits found</div>
          ) : (
            <>
              {commits?.map((c) => (
                <button
                  type="button"
                  key={c.sha}
                  className="commit-row"
                  onClick={() => pick(c.sha)}
                  title={c.sha}
                >
                  <span className="sha">{c.shortSha}</span>
                  <span className="subject">{c.subject}</span>
                  {c.body && <span className="body">{snippet(c.body)}</span>}
                  <span className="age">{formatAge(c.ageSeconds)}</span>
                </button>
              ))}
              {hasMore && (
                <button
                  type="button"
                  className="commit-row commit-more"
                  disabled={loadingMore}
                  onClick={() => onLoadMore()}
                >
                  {loadingMore ? "loading…" : "load 10 more"}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function snippet(body: string): string {
  const oneLine = body.replace(/\s+/g, " ").trim();
  return oneLine.length > 60 ? `${oneLine.slice(0, 60)}…` : oneLine;
}

function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 365) return `${d}d`;
  return `${Math.floor(d / 365)}y`;
}
