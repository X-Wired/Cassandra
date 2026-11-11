import type { RunReport } from "../../shared/native/types";
import type { ReactNode } from "react";
import { BarChart3, Settings2 } from "lucide-react";
import { ProjectDataImport } from "./ProjectDataImport";
import { ProjectLibrary } from "./ProjectLibrary";
import type {
  Contract,
  PipelineConfig,
  Preferences,
  ProjectEdaSettings,
  ProjectManifest,
  StorageMode,
} from "../../shared/native/types";
import "./projects.css";

export type ProjectPageProps = {
  project: ProjectManifest;
  path: string;
  preferences: Preferences;
  onPreferences: (value: Preferences) => void;
  onProject: (value: ProjectManifest) => void;
  busy: boolean;
  sources: ReactNode;
  sourceCount: number;
  workspaceActions: ReactNode;
  onAddFiles: () => void;
  onAddFolder: () => void;
  onAddDatabase?: () => void;
  sqlDocumentActions?: ReactNode;
  onDropSources: (paths: string[]) => void;
  onError: (error: unknown) => void;
  executionSettings: ReactNode;
  edaSettings: ProjectEdaSettings;
  onEdaSettings: (value: ProjectEdaSettings) => void;
  onChooseOutput: (kind: "report_directory" | "plots_directory") => void;
  onConfigure: (page: "SQL Lab" | "Data Quality" | "Pipelines") => void;
  onSave: () => void;
  onDeleteRun: (id: string) => void;
  onReplayRun: (id: string) => void;
  onLoadQuery: (query: string, tables: string[]) => void;
  onLoadPipeline: (pipeline: PipelineConfig) => void;
  onLoadContract: (contract: Contract) => void;
  currentQuery: string;
  currentTables: string[];
  currentPipeline: PipelineConfig;
  currentContract: Contract;
};

export function ProjectPage(props: ProjectPageProps) {
  const {
    project,
    path,
    preferences,
    onPreferences,
    onProject,
    busy,
    sources,
    sourceCount,
    workspaceActions,
    onAddFiles,
    onAddFolder,
    onAddDatabase,
    onDropSources,
    onError,
    executionSettings,
    edaSettings,
    onEdaSettings,
    onChooseOutput,
    onConfigure,
    onSave,
  } = props;
  const mode = (value: string): StorageMode =>
    value === "snapshots" ? "snapshots" : "references";
  return (
    <section
      className="project-configuration"
      aria-label="Project configuration"
    >
      <header className="project-heading">
        <div>
          <span className="eyebrow">PROJECT WORKSPACE</span>
          <h1>Project configuration</h1>
          <p title={path}>{path}</p>
        </div>
        <div className="project-heading-actions">
          {workspaceActions}
          <button
            className="button primary small"
            disabled={busy}
            onClick={onSave}
          >
            Save project
          </button>
        </div>
      </header>
      <section className="project-settings-strip" aria-label="Project settings">
        <label>
          Project name
          <input
            value={project.name}
            onChange={(event) =>
              onProject({ ...project, name: event.target.value })
            }
          />
        </label>
        <label>
          Save project runs
          <select
            value={project.storage_mode ?? "inherit"}
            title="By path references original files. By analysis keeps verified input snapshots for future runs."
            onChange={(event) =>
              onProject({
                ...project,
                storage_mode:
                  event.target.value === "inherit"
                    ? null
                    : mode(event.target.value),
              })
            }
          >
            <option value="inherit">Use global default</option>
            <option value="references">By path</option>
            <option value="snapshots">By analysis</option>
          </select>
        </label>
        <label>
          Global storage default
          <select
            value={preferences.storage_mode}
            onChange={(event) =>
              onPreferences({ storage_mode: mode(event.target.value) })
            }
          >
            <option value="references">By path</option>
            <option value="snapshots">By analysis</option>
          </select>
        </label>
        <p className="project-storage-hint">
          <Settings2 size={15} />
          <span>
            By path keeps file references.
            <br />
            By analysis keeps input snapshots.
          </span>
        </p>
      </section>
      <div className="project-main-grid">
        <section
          className="project-card project-data-card"
          aria-label="Project datasets"
        >
          <header className="project-card-heading">
            <h2>Data sources</h2>
            <span className="project-count">
              {sourceCount} {sourceCount === 1 ? "dataset" : "datasets"}
            </span>
          </header>
          <ProjectDataImport
            compact
            busy={busy}
            onAddFiles={onAddFiles}
            onAddFolder={onAddFolder}
            onAddDatabase={onAddDatabase}
            onDrop={onDropSources}
            onError={onError}
          />
          {props.sqlDocumentActions}
          {sources}
        </section>
        <section
          className="project-card project-analysis-card"
          aria-label="Analysis configuration"
        >
          <header className="project-card-heading">
            <h2>
              <BarChart3 size={16} /> Analysis
            </h2>
            <div className="project-workflow-links">
              <button
                className="button secondary small"
                onClick={() => onConfigure("SQL Lab")}
              >
                Configure SQL
              </button>
              <button
                className="button secondary small"
                onClick={() => onConfigure("Data Quality")}
              >
                Data quality
              </button>
              <button
                className="button secondary small"
                onClick={() => onConfigure("Pipelines")}
              >
                Pipelines
              </button>
            </div>
          </header>
          <div className="project-analysis-columns">
            <section
              className="project-execution"
              aria-label="Execution settings"
            >
              <h3>Execution settings</h3>
              {executionSettings}
            </section>
            <section
              className="project-eda-settings"
              aria-label="EDA reports and charts"
            >
              <h3>EDA reports and charts</h3>
              <label>
                Report format
                <select
                  value={edaSettings.report_format}
                  onChange={(event) =>
                    onEdaSettings({
                      ...edaSettings,
                      report_format:
                        event.target.value === "static"
                          ? "static"
                          : "interactive",
                    })
                  }
                >
                  <option value="interactive">Interactive dashboard</option>
                  <option value="static">Static summary</option>
                </select>
              </label>
              {(["report_directory", "plots_directory"] as const).map(
                (kind) => (
                  <div className="project-output" key={kind}>
                    <button
                      className="path-select"
                      title={edaSettings[kind] ?? undefined}
                      onClick={() => onChooseOutput(kind)}
                    >
                      {kind === "report_directory"
                        ? "Report folder"
                        : "Chart folder"}{" "}
                      · {edaSettings[kind] ?? "Choose folder"}
                    </button>
                    {edaSettings[kind] && (
                      <button
                        className="project-icon-button"
                        aria-label={`Clear ${kind === "report_directory" ? "report folder" : "chart folder"}`}
                        title="Clear output folder"
                        onClick={() =>
                          onEdaSettings({ ...edaSettings, [kind]: null })
                        }
                      >
                        ×
                      </button>
                    )}
                  </div>
                ),
              )}
            </section>
          </div>
        </section>
        <ProjectLibrary {...props} />
      </div>
    </section>
  );
}

export function RunDetails({ run }: { run: RunReport }) {
  return (
    <details className="panel workspace-panel">
      <summary>
        {run.workflow} · {run.status} · {(run.duration_ms / 1000).toFixed(2)} s
      </summary>
      <p>
        Mode: {run.plan.resolved_mode} · Result rows: {run.result_rows ?? "N/A"}{" "}
        · Rows written: {run.rows_written ?? "N/A"} · Workspace peak:{" "}
        {run.peak_workspace_bytes.toLocaleString()} bytes
      </p>
      {run.error && (
        <p role="alert">
          {run.error.code}: {run.error.message}
        </p>
      )}
      {run.warnings.map((w) => (
        <p key={w}>{w}</p>
      ))}
      <ul>
        {run.outputs.map((path) => (
          <li key={path}>{path}</li>
        ))}
      </ul>
      <table>
        <thead>
          <tr>
            <th>Stage</th>
            <th>Duration</th>
          </tr>
        </thead>
        <tbody>
          {run.stages.map((stage, i) => (
            <tr key={i}>
              <td>{stage.name}</td>
              <td>{stage.duration_ms} ms</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
