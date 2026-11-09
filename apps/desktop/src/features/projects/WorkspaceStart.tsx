import { Activity, File, FolderOpen, FolderPlus } from "lucide-react";
import type { RecentProject } from "./recentProjects";
import "./projects.css";

export function WorkspaceStart({
  busy,
  compact = false,
  inline = false,
  onNew,
  onOpen,
  onSingle,
  recentProjects = [],
  onRecent,
  openingProject = null,
  onSkipStartup,
}: {
  busy: boolean;
  compact?: boolean;
  inline?: boolean;
  onNew: () => void;
  onOpen: () => void;
  onSingle: () => void;
  recentProjects?: RecentProject[];
  onRecent?: (path: string) => void;
  openingProject?: string | null;
  onSkipStartup?: () => void;
}) {
  return (
    <section
      className={`workspace-start${compact ? " workspace-start-compact" : ""}${inline ? " workspace-start-inline" : ""}`}
      aria-labelledby={inline ? undefined : "workspace-start-title"}
      aria-label={inline ? "Workspace actions" : undefined}
      aria-busy={busy}
    >
      {!inline && (
        <>
          <Activity
            className="workspace-start-mark"
            size={76}
            strokeWidth={1}
            aria-hidden="true"
          />
          <h1 id="workspace-start-title">
            {openingProject
              ? "Opening recent project…"
              : "Open a project or file"}
          </h1>
          <p
            className="workspace-start-description"
            role={openingProject ? "status" : undefined}
          >
            {openingProject
              ? "Restoring your most recent project."
              : "Work with several datasets and keep your analysis settings and run history together."}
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
      {openingProject && onSkipStartup && (
        <button
          className="button secondary small workspace-skip-reopen"
          onClick={onSkipStartup}
        >
          Skip reopening
        </button>
      )}
      {!compact && !inline && (
        <section
          className="workspace-recent-projects"
          aria-labelledby="workspace-recent-projects-title"
        >
          <h2 id="workspace-recent-projects-title">
            Recent projects<span>Last opened</span>
          </h2>
          {recentProjects.length ? (
            <ol>
              {recentProjects.slice(0, 3).map((project) => (
                <li key={project.path}>
                  <button
                    className="workspace-recent-project"
                    disabled={busy}
                    aria-label={`Open recent project ${project.name}`}
                    onClick={() => onRecent?.(project.path)}
                    title={project.path}
                  >
                    <FolderOpen size={18} aria-hidden="true" />
                    <span className="workspace-recent-details">
                      <strong>{project.name}</strong>
                      <span>{project.path}</span>
                    </span>
                    <time dateTime={new Date(project.openedAt).toISOString()}>
                      {new Date(project.openedAt).toLocaleDateString(
                        undefined,
                        { month: "short", day: "numeric", year: "numeric" },
                      )}
                    </time>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p>No recent projects yet.</p>
          )}
        </section>
      )}
    </section>
  );
}
