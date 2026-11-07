import { useRef, useState } from "react";
import {
  ArrowDownToLine,
  FolderOpen,
  History,
  Play,
  Square,
  Table2,
  X,
} from "lucide-react";
import type { DataPreview, QueryHistoryEntry } from "../../shared/native/types";
import { SqlHistory } from "./SqlHistory";
import { PagedDataTable } from "../../shared/ui/PagedDataTable";
import { SqlCatalog, type SqlCatalogProps } from "./SqlCatalog";
import {
  ExecutionSummary,
  type ExecutionSummaryProps,
} from "../../shared/ui/ExecutionSummary";
import { SqlQueryEditor, type SqlQueryEditorHandle } from "./SqlQueryEditor";
import "./sql.css";

export function SqlPage({
  sql,
  setSql,
  output,
  onChooseOutput,
  onClearOutput,
  onChoose,
  onRun,
  onClear,
  busy,
  preview,
  previewBusy,
  onPage,
  sources,
  attached,
  onAttached,
  schemas,
  sourceStates,
  onInspect,
  onRefresh,
  onLocate,
  onRemove,
  settings,
  plan,
  latestRun,
  jobs,
  onCancel,
  history,
  onLoadHistory,
  onClearHistory,
}: SqlCatalogProps &
  ExecutionSummaryProps & {
    sql: string;
    setSql: (value: string) => void;
    output: string;
    onChooseOutput: () => void;
    onClearOutput: () => void;
    onChoose: () => void;
    onRun: () => void;
    onClear: () => void;
    busy: boolean;
    preview: DataPreview | null;
    previewBusy: boolean;
    onPage: (offset: number) => void;
    history: QueryHistoryEntry[];
    onLoadHistory: (entry: QueryHistoryEntry) => void;
    onClearHistory: () => void;
  }) {
  const [view, setView] = useState("Catalog");
  const editor = useRef<SqlQueryEditorHandle>(null);
  const activeJob = jobs.find(
    (job) => job.status === "running" || job.status === "queued",
  );
  return (
    <div
      className="sql-workspace"
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key === "Enter" &&
          !busy
        ) {
          event.preventDefault();
          onRun();
        }
      }}
    >
      <div className="sql-workspace-toolbar">
        <div>
          <span className="eyebrow">SQL LAB</span>
          <h1>Query local tables</h1>
        </div>
        <div className="sql-workspace-actions">
          {activeJob && (
            <span className="sql-background" role="status">
              <span title={activeJob.message ?? activeJob.stage}>
                {activeJob.stage || activeJob.status}
              </span>
              <button
                className="sql-text-button"
                aria-label="Cancel active job"
                onClick={() => onCancel(activeJob.jobId)}
              >
                <Square size={11} /> Cancel
              </button>
            </span>
          )}
          <button className="button secondary small" onClick={onChoose}>
            <FolderOpen size={14} /> Open dataset
          </button>
          <button
            className="button secondary small"
            aria-pressed={view === "History"}
            onClick={() => setView(view === "History" ? "Catalog" : "History")}
          >
            <History size={14} /> History ({history.length})
          </button>
        </div>
      </div>
      <div className="sql-workspace-grid">
        <section
          className="sql-workspace-panel sql-workspace-sidebar"
          aria-label="SQL workspace"
        >
          <header className="sql-panel-heading">
            <h2>Workspace</h2>
            <span className="sql-badge">{attached.length} TABLES</span>
          </header>
          <div className="sql-side-content">
            <label className="sql-select">
              <span>Workspace view</span>
              <select
                aria-label="Workspace view"
                value={view}
                onChange={(event) => setView(event.target.value)}
              >
                {[
                  "Catalog",
                  "History",
                  "Settings",
                  "Jobs",
                  "Preflight",
                  "Last run",
                ].map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            {view === "Catalog" ? (
              <SqlCatalog
                sources={sources}
                attached={attached}
                onAttached={onAttached}
                schemas={schemas}
                sourceStates={sourceStates}
                onInspect={onInspect}
                onRefresh={onRefresh}
                onLocate={onLocate}
                onRemove={onRemove}
                onInsert={(fragment) => editor.current?.insert(fragment)}
              />
            ) : view === "History" ? (
              <SqlHistory
                history={history}
                onClear={onClearHistory}
                onLoad={(entry) => {
                  onLoadHistory(entry);
                  editor.current?.focus();
                }}
              />
            ) : (
              <ExecutionSummary
                key={view}
                view={view}
                settings={settings}
                plan={plan}
                latestRun={latestRun}
                jobs={jobs}
                onCancel={onCancel}
              />
            )}
          </div>
        </section>
        <div className="sql-query-and-results">
          <section
            className="sql-workspace-panel sql-query-panel"
            aria-label="Query editor"
          >
            <header className="sql-panel-heading">
              <div>
                <h2>Query editor</h2>
                <p>Use attached table aliases or local paths in FROM.</p>
              </div>
              <button
                className="button primary small"
                aria-keyshortcuts="Control+Enter Meta+Enter"
                onClick={onRun}
                disabled={busy || !sql.trim()}
              >
                <Play size={13} /> Run query
              </button>
            </header>
            <SqlQueryEditor ref={editor} sql={sql} onChange={setSql} />
          </section>
          <section
            className="sql-workspace-panel sql-results-panel"
            aria-label="Query results"
          >
            <header className="sql-panel-heading">
              <div>
                <h2>Results</h2>
                <p>
                  {busy
                    ? "Query running in the background…"
                    : preview
                      ? `${preview.total_rows.toLocaleString()} rows · ${preview.total_columns.toLocaleString()} columns`
                      : "Run a query to inspect its result set."}
                </p>
              </div>
              <div className="sql-results-actions">
                <button
                  className="sql-export-target"
                  title={
                    output
                      ? `Export on next run: ${output}`
                      : "Choose optional export for the next query run"
                  }
                  onClick={onChooseOutput}
                >
                  <ArrowDownToLine size={13} />
                  <span>
                    {output ? output.split(/[\\/]/).pop() : "Export on run"}
                  </span>
                </button>
                {output && (
                  <button
                    className="sql-icon-button"
                    aria-label="Clear export path"
                    onClick={onClearOutput}
                  >
                    <X size={12} />
                  </button>
                )}
                {preview && (
                  <button
                    className="sql-text-button"
                    aria-label="Clear query results"
                    onClick={onClear}
                  >
                    Clear
                  </button>
                )}
              </div>
            </header>
            <div className="sql-result-content">
              {preview ? (
                <PagedDataTable
                  key={preview.dataset_id}
                  preview={preview}
                  onPage={onPage}
                  columnsPerPage={6}
                  loading={previewBusy}
                />
              ) : (
                <div className="sql-empty">
                  <Table2 size={22} />
                  <p>
                    {busy
                      ? "Waiting for query results…"
                      : "Your query results will appear here."}
                  </p>
                  <small>Rows and columns are paged to fit this view.</small>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
      <div className="sql-workspace-footer">
        <span>Polars SQL · local files only</span>
        <span>
          {busy ? "Query running" : "Ready"} · Ctrl / ⌘ + Enter to run
        </span>
      </div>
    </div>
  );
}
