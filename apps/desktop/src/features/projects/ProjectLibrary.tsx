import { useEffect, useId, useRef, useState } from "react";
import { BookOpen, History, Save, X } from "lucide-react";
import { ExecutionSummary } from "../../shared/ui/ExecutionSummary";
import { Pager } from "../../shared/ui/Pager";
import type { ProjectRun } from "../../shared/native/types";
import type { ProjectPageProps } from "./ProjectPage";

function RunDialog({
  history,
  onClose,
}: {
  history: ProjectRun;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null),
    close = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    const previous = document.activeElement;
    close.current?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  return (
    <div
      className="project-run-backdrop"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
        if (event.key !== "Tab") return;
        const controls = panel.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled),select,input,[tabindex='0']",
        );
        if (!controls?.length) return;
        const first = controls[0],
          last = controls[controls.length - 1];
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
        className="project-run-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        ref={panel}
      >
        <header>
          <h2 id={id}>Saved run details</h2>
          <button
            ref={close}
            className="project-icon-button"
            aria-label="Close run details"
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </header>
        <p className="project-line">
          {new Date(history.run.started_unix_ms).toLocaleString()} ·{" "}
          {history.sources.length
            ? "By analysis · source snapshots"
            : "By path · source references"}
        </p>
        <ExecutionSummary
          key={history.run.run_id}
          view="Last run"
          latestRun={history.run}
          plan={null}
          settings={null}
          jobs={[]}
          onCancel={() => undefined}
        />
      </div>
    </div>
  );
}

type LibraryProps = Pick<
  ProjectPageProps,
  | "project"
  | "onProject"
  | "onLoadQuery"
  | "onLoadPipeline"
  | "onLoadContract"
  | "onDeleteRun"
  | "onReplayRun"
  | "currentQuery"
  | "currentTables"
  | "currentPipeline"
  | "currentContract"
>;
type Collection = "Queries" | "Pipelines" | "Contracts" | "Runs";

export function ProjectLibrary({
  project,
  onProject,
  onLoadQuery,
  onLoadPipeline,
  onLoadContract,
  onDeleteRun,
  onReplayRun,
  currentQuery,
  currentTables,
  currentPipeline,
  currentContract,
}: LibraryProps) {
  const [collection, setCollection] = useState<Collection>("Queries"),
    [offset, setOffset] = useState(0),
    [queryName, setQueryName] = useState("");
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const runs = [...project.history].reverse();
  const names =
    collection === "Queries"
      ? project.queries.map((value) => value.name)
      : collection === "Pipelines"
        ? project.pipelines.map((value) => value.name)
        : collection === "Contracts"
          ? project.contracts.map((_, index) => `Contract ${index + 1}`)
          : runs.map(
              ({ run }) =>
                `${run.workflow} · ${new Date(run.started_unix_ms).toLocaleString()}`,
            );
  const index = Math.min(offset, Math.max(0, names.length - 1));
  const history = runs[index];
  const details = project.history.find(({ run }) => run.run_id === detailsId);
  const handleLoad = () => {
    if (collection === "Queries") {
      const query = project.queries[index];
      onLoadQuery(query.query, query.tables);
    } else if (collection === "Pipelines")
      onLoadPipeline(project.pipelines[index]);
    else if (collection === "Contracts")
      onLoadContract(project.contracts[index]);
  };
  return (
    <section
      className="project-card project-library"
      aria-label="Saved configurations and runs"
    >
      <header className="project-card-heading">
        <h2>
          <BookOpen size={16} /> Project library
        </h2>
        <select
          aria-label="Library collection"
          value={collection}
          onChange={(event) => {
            const value = event.target.value;
            if (
              value === "Queries" ||
              value === "Pipelines" ||
              value === "Contracts" ||
              value === "Runs"
            ) {
              setCollection(value);
              setOffset(0);
            }
          }}
        >
          <option value="Queries">Queries ({project.queries.length})</option>
          <option value="Pipelines">
            Pipelines ({project.pipelines.length})
          </option>
          <option value="Contracts">
            Contracts ({project.contracts.length})
          </option>
          <option value="Runs">Run history ({project.history.length})</option>
        </select>
      </header>
      {collection !== "Runs" && (
        <div className="project-library-save">
          {collection === "Queries" ? (
            <input
              aria-label="Query name"
              placeholder="Name the current query"
              value={queryName}
              onChange={(event) => setQueryName(event.target.value)}
            />
          ) : (
            <span
              className="project-line"
              title={
                collection === "Pipelines"
                  ? currentPipeline.name
                  : `${currentContract.rules.length} rules`
              }
            >
              {collection === "Pipelines"
                ? currentPipeline.name
                : `${currentContract.rules.length} rules in current contract`}
            </span>
          )}
          <button
            className="button secondary small"
            disabled={collection === "Queries" && !queryName.trim()}
            onClick={() => {
              if (collection === "Queries")
                onProject({
                  ...project,
                  queries: [
                    ...project.queries.filter(
                      (value) => value.name !== queryName.trim(),
                    ),
                    {
                      name: queryName.trim(),
                      query: currentQuery,
                      tables: currentTables,
                    },
                  ],
                });
              else if (collection === "Pipelines")
                onProject({
                  ...project,
                  pipelines: [
                    ...project.pipelines.filter(
                      (value) => value.name !== currentPipeline.name,
                    ),
                    currentPipeline,
                  ],
                });
              else
                onProject({
                  ...project,
                  contracts: [...project.contracts, currentContract],
                });
            }}
          >
            <Save size={12} /> Save current{" "}
            {collection === "Queries"
              ? "query"
              : collection === "Pipelines"
                ? "pipeline"
                : "contract"}
          </button>
        </div>
      )}
      {names.length ? (
        <>
          <div className="project-library-picker">
            <select
              aria-label={
                collection === "Runs" ? "Saved run" : "Saved configuration"
              }
              value={index}
              onChange={(event) => setOffset(Number(event.target.value))}
            >
              {names.map((name, index) => (
                <option key={index} value={index}>
                  {name}
                </option>
              ))}
            </select>
            {collection !== "Runs" && (
              <button
                className="button secondary small"
                aria-label={`Load ${collection === "Queries" ? "query" : collection === "Pipelines" ? "pipeline" : "contract"} ${names[index]}`}
                onClick={handleLoad}
              >
                Load
              </button>
            )}
          </div>
          {collection === "Runs" && history && (
            <>
              <div className="project-run-summary">
                <span>{history.run.status}</span>
                <span>{(history.run.duration_ms / 1000).toFixed(2)} s</span>
                <span>
                  {history.run.result_rows?.toLocaleString() ?? "—"} rows
                </span>
              </div>
              <div className="project-run-actions">
                <button
                  className="button secondary small"
                  onClick={() => setDetailsId(history.run.run_id)}
                >
                  Run details
                </button>
                <button
                  className="button secondary small"
                  onClick={() => onReplayRun(history.run.run_id)}
                  aria-label="Repeat workflow (same outputs)"
                >
                  Repeat workflow
                </button>
                <button
                  className="button secondary small"
                  onClick={() => onDeleteRun(history.run.run_id)}
                >
                  Delete history entry
                </button>
              </div>
            </>
          )}
          <Pager
            label={
              collection === "Runs" ? "Saved runs" : "Saved configurations"
            }
            offset={index}
            size={1}
            total={names.length}
            onPage={setOffset}
          />
        </>
      ) : (
        <div className="project-library-empty">
          <History size={18} />
          <p>
            {collection === "Runs"
              ? "No saved runs yet."
              : `No saved ${collection.toLowerCase()} yet.`}
          </p>
        </div>
      )}
      {details && (
        <RunDialog history={details} onClose={() => setDetailsId(null)} />
      )}
    </section>
  );
}
