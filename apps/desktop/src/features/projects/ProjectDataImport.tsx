import { useEffect, useRef, useState } from "react";
import { Database, Files, FolderPlus, UploadCloud } from "lucide-react";
import { native } from "../../shared/native/commands";

export function ProjectDataImport({
  busy,
  onAddFiles,
  onAddFolder,
  onAddDatabase,
  onDrop,
  onError,
  compact = false,
}: {
  busy: boolean;
  onAddFiles: () => void;
  onAddFolder: () => void;
  onAddDatabase?: () => void;
  onDrop: (paths: string[]) => void;
  onError: (error: unknown) => void;
  compact?: boolean;
}) {
  const area = useRef<HTMLElement>(null);
  const handlers = useRef({ busy, onDrop, onError });
  handlers.current = { busy, onDrop, onError };
  const [isOver, setIsOver] = useState(false);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    void native
      .subscribeFileDrop((event) => {
        if (disposed) return;
        const bounds = area.current?.getBoundingClientRect();
        const position = event.type === "leave" ? null : event.position;
        // Tauri positions are physical pixels; DOM bounds are CSS pixels.
        const scale = window.devicePixelRatio || 1;
        const target =
          position &&
          document.elementFromPoint?.(position.x / scale, position.y / scale);
        const isUnobstructed =
          !document.elementFromPoint ||
          (target && area.current?.contains(target));
        const inside =
          !handlers.current.busy &&
          isUnobstructed &&
          bounds &&
          bounds.width > 0 &&
          bounds.height > 0 &&
          position &&
          position.x / scale >= bounds.left &&
          position.x / scale <= bounds.right &&
          position.y / scale >= bounds.top &&
          position.y / scale <= bounds.bottom;
        setIsOver(Boolean(inside && event.type !== "drop"));
        if (inside && event.type === "drop" && event.paths.length)
          handlers.current.onDrop(event.paths);
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch((error) => {
        if (!disposed) handlers.current.onError(error);
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);
  return (
    <section
      ref={area}
      aria-label="Project data"
      aria-busy={busy}
      className={`project-data-import${compact ? " project-data-import-compact" : ""}${isOver && !busy ? " is-over" : ""}`}
    >
      <div className="project-import-heading">
        <UploadCloud
          size={compact ? 23 : 32}
          strokeWidth={1.4}
          aria-hidden="true"
        />
        <h3>Project data</h3>
      </div>
      <p>
        {busy
          ? "Adding project data…"
          : isOver
            ? "Drop to add these datasets"
            : "Drag files or folders here"}
      </p>
      <div className="project-data-actions">
        <button className="button primary" disabled={busy} onClick={onAddFiles}>
          <Files size={17} /> Add files
        </button>
        {onAddDatabase && (
          <button
            className="button secondary"
            disabled={busy}
            onClick={onAddDatabase}
          >
            <Database size={17} /> Add database
          </button>
        )}
        <button
          className="button secondary"
          disabled={busy}
          onClick={onAddFolder}
        >
          <FolderPlus size={17} /> Add folder
        </button>
      </div>
      <small>
        CSV, TSV, Parquet, Arrow, Excel, JSON and SQL · Folders include
        subfolders
      </small>
    </section>
  );
}
