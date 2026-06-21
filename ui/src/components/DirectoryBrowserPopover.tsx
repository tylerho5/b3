import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { BrowseDirResponse } from "../types/shared";

interface Props {
  initialPath: string | null;
  onClose: () => void;
  onSelect: (path: string) => void;
}

export function DirectoryBrowserPopover({
  initialPath,
  onClose,
  onSelect,
}: Props) {
  const [data, setData] = useState<BrowseDirResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const browse = (path?: string) => {
    setLoading(true);
    setError(null);
    api
      .browseDir(path)
      .then((r) => setData(r))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    browse(initialPath ?? undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const segments = data ? pathSegments(data.path) : [];

  return (
    <div className="modal">
      <div className="modal-content dir-browser">
        <div className="modal-header">choose base repo directory</div>
        <div className="dir-toolbar">
          <button
            type="button"
            className="secondary"
            disabled={!data?.parent || loading}
            onClick={() => data?.parent && browse(data.parent)}
          >
            ↰ up
          </button>
          <div className="dir-breadcrumb">
            {segments.map((seg) => (
              <button
                type="button"
                key={seg.path}
                className="dir-crumb"
                onClick={() => browse(seg.path)}
              >
                {seg.label}
              </button>
            ))}
          </div>
        </div>
        <div className="modal-body">
          {loading && <div className="dir-status">loading…</div>}
          {error && !loading && <div className="refiner-error">{error}</div>}
          {data && !loading && !error &&
            (data.entries.length === 0 ? (
              <div className="dir-status">no subdirectories</div>
            ) : (
              data.entries.map((entry) => (
                <button
                  type="button"
                  key={entry.name}
                  className={`dir-entry${entry.isGitRepo ? " is-git" : ""}`}
                  onClick={() => browse(joinPath(data.path, entry.name))}
                >
                  <span className="dir-entry-name">{entry.name}</span>
                  {entry.isGitRepo && (
                    <span className="dir-entry-badge">git</span>
                  )}
                </button>
              ))
            ))}
        </div>
        <div className="modal-footer">
          <span className="modal-status">{data?.path ?? ""}</span>
          <button type="button" className="secondary" onClick={onClose}>
            cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={!data}
            onClick={() => data && onSelect(data.path)}
          >
            use this directory
          </button>
        </div>
      </div>
    </div>
  );
}

function joinPath(base: string, name: string): string {
  return base.endsWith("/") ? base + name : `${base}/${name}`;
}

function pathSegments(abs: string): { label: string; path: string }[] {
  const parts = abs.split("/").filter(Boolean);
  const segs: { label: string; path: string }[] = [{ label: "/", path: "/" }];
  let cur = "";
  for (const p of parts) {
    cur += `/${p}`;
    segs.push({ label: p, path: cur });
  }
  return segs;
}
