import { Activity, File, FolderOpen, FolderPlus } from "lucide-react";
import "./projects.css";

export function WorkspaceStart({
  busy,
  compact = false,
  inline = false,
  onNew,
  onOpen,
  onSingle,
}: {
  busy: boolean;
  compact?: boolean;
  inline?: boolean;
  onNew: () => void;
  onOpen: () => void;
  onSingle: () => void;
}) {
  return (
    <section
      className={`workspace-start${compact ? " workspace-start-compact" : ""}${inline ? " workspace-start-inline" : ""}`}
      aria-labelledby={inline ? undefined : "workspace-start-title"}
      aria-label={inline ? "Workspace actions" : undefined}
    >
      {!inline && (
        <>
          <Activity
            className="workspace-start-mark"
            size={76}
            strokeWidth={1}
            aria-hidden="true"
          />
          <h1 id="workspace-start-title">Open a project or file</h1>
          <p className="workspace-start-description">
            Work with several datasets and keep your analysis settings and run
            history together.
          </p>
        </>
      )}
      <div className="workspace-start-actions">
        <button
          className="workspace-start-action"
          aria-label="Create project"
          disabled={busy}
          onClick={onNew}
        >
          <FolderPlus size={18} /> <span>Create project</span>
          <kbd aria-hidden="true">Ctrl/⌘ N</kbd>
        </button>
        <button
          className="workspace-start-action"
          aria-label="Open project"
          disabled={busy}
          onClick={onOpen}
        >
          <FolderOpen size={18} /> <span>Open project</span>
          <kbd aria-hidden="true">Ctrl/⌘ ⇧ O</kbd>
        </button>
        <button
          className="workspace-start-action workspace-single"
          aria-label="Or just open a single file"
          disabled={busy}
          onClick={onSingle}
        >
          <File size={18} />{" "}
          <span>{inline ? "Single file" : "Or just open a single file"}</span>
        </button>
      </div>
    </section>
  );
}
