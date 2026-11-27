import { useEffect, useRef } from "react";
import { Database, FileCode2, FileSpreadsheet } from "lucide-react";

export function QuickSourceDialog({
  onCsv,
  onSqlFile,
  onSqlDatabase,
  onClose,
  canConnectDatabase,
}: {
  onCsv: () => void;
  onSqlFile: () => void;
  onSqlDatabase: () => void;
  onClose: () => void;
  canConnectDatabase: boolean;
}) {
  const firstChoice = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement;
    firstChoice.current?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  return (
    <div
      className="dialog-backdrop"
      onKeyDown={(event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Escape") onClose();
        if (event.key !== "Tab") return;
        const controls = panel.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled)",
        );
        if (!controls?.length) return;
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <div
        className="dialog-panel quick-source-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-source-title"
        ref={panel}
      >
        <div className="toolbar">
          <h2 id="quick-source-title">Add quick source</h2>
          <button className="button secondary" onClick={onClose}>
            Close
          </button>
        </div>
        <p>Register a source now. Cassandra reads its data when you use it.</p>
        <div className="quick-source-options">
          <button
            ref={firstChoice}
            className="quick-source-choice"
            onClick={onCsv}
          >
            <FileSpreadsheet size={18} aria-hidden="true" />
            <span>
              <strong>CSV file</strong>
              <small>Add a local CSV without inspecting or profiling it.</small>
            </span>
          </button>
          <button className="quick-source-choice" onClick={onSqlFile}>
            <FileCode2 size={18} aria-hidden="true" />
            <span>
              <strong>SQL query file</strong>
              <small>Load a .sql file into SQL Lab.</small>
            </span>
          </button>
          <button
            className="quick-source-choice"
            disabled={!canConnectDatabase}
            onClick={onSqlDatabase}
          >
            <Database size={18} aria-hidden="true" />
            <span>
              <strong>SQL database</strong>
              <small>
                {canConnectDatabase
                  ? "Register PostgreSQL or SQLite tables without copying them."
                  : "Create or open a project to register SQL tables."}
              </small>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
