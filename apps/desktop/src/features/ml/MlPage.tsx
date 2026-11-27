import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Play, Square } from "lucide-react";
import { native, saveFile } from "../../shared/native/commands";
import { errorMessage, mlJobReport } from "../../shared/native/decode";
import type {
  MlCapabilities,
  MlJoin,
  MlModel,
  MlReport,
  MlRequest,
  MlScope,
  MlSplit,
  MlSummary,
  MlTask,
} from "../../shared/native/mlTypes";
import type { CatalogEntry, JobUpdate } from "../../shared/native/types";
import { Pager } from "../../shared/ui/Pager";
import { WorkflowTabs } from "../../shared/ui/WorkflowTabs";
import { MlDataSettings } from "./MlDataSettings";
import { MlEvaluationSettings, MlModelSettings } from "./MlModelSettings";
import { MlResults } from "./MlResults";
import {
  blankJoin,
  columnsFor,
  evaluationIssue,
  modelNames,
  predictorIssue,
  taskNames,
  targetIssue,
  validJoins,
  validModel,
  type Inspections,
} from "./mlSettings";
import "./ml.css";

type RunJob = (
  start: () => Promise<string>,
  accept: (job: JobUpdate) => void,
) => Promise<string>;
type Inspection = {
  sources: CatalogEntry[];
  metadata: Inspections;
  error: string;
};

export function MlPage({
  catalog,
  sourceStates,
  prepareSources,
  scope,
  jobs,
  runJob,
  disabled = false,
}: {
  catalog: CatalogEntry[];
  sourceStates: Record<string, string>;
  prepareSources?: (sources: CatalogEntry[]) => Promise<void>;
  scope: MlScope;
  jobs: JobUpdate[];
  runJob: RunJob;
  disabled?: boolean;
}) {
  const trainingStatusId = useId();
  const [selected, setSelected] = useState<string[]>([]);
  const [configurationTab, setConfigurationTab] = useState("Data");
  const sourceSelection = useRef<HTMLFieldSetElement>(null);
  const [combine, setCombine] = useState<"append" | "join">("append");
  const [baseId, setBaseId] = useState("");
  const [joinOrder, setJoinOrder] = useState<string[]>([]);
  const [joinDrafts, setJoinDrafts] = useState<Record<string, MlJoin>>({});
  const [predictors, setPredictors] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [task, setTask] = useState<MlTask>("classification");
  const [models, setModels] = useState<MlModel[]>([]);
  const [split, setSplit] = useState<MlSplit>({
    kind: "random",
    test_percent: 20,
  });
  const [seed, setSeed] = useState(42);
  const [capabilities, setCapabilities] = useState<MlCapabilities | null>(null);
  const [capabilityAttempt, setCapabilityAttempt] = useState(0);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [jobId, setJobId] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [report, setReport] = useState<MlReport | null>(null);
  const [runError, setRunError] = useState("");
  const [history, setHistory] = useState<MlSummary[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [offset, setOffset] = useState(0);
  const [resultTabVersion, setResultTabVersion] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState("");
  const mounted = useRef(false);
  const pending = useRef(false);
  const prepareSourcesRef = useRef(prepareSources);
  prepareSourcesRef.current = prepareSources;
  const activeId = useRef("");
  const historyRequest = useRef(0);
  const sources = useMemo(
    () => catalog.filter(({ id }) => selected.includes(id)),
    [catalog, selected],
  );
  const sourceIssue = sources.find(({ id }) =>
    ["changed", "missing"].includes(sourceStates[id]),
  );
  const metadata = inspection?.sources === sources ? inspection.metadata : {};
  const inspecting =
    sources.length > 0 && !sourceIssue && inspection?.sources !== sources;
  const inspectionIssue = sourceIssue
    ? "Refresh or locate " + sourceIssue.alias + " in Overview before training."
    : inspection?.sources === sources
      ? inspection.error
      : "";
  const mode = sources.length > 1 ? combine : "append";
  const base = sources.some(({ id }) => id === baseId)
    ? baseId
    : (sources[0]?.id ?? "");
  const ids = sources.map(({ id }) => id).filter((id) => id !== base);
  const joins = [
    ...joinOrder.filter((id) => ids.includes(id)),
    ...ids.filter((id) => !joinOrder.includes(id)),
  ].map((id) => joinDrafts[id] ?? blankJoin(id));
  const columns = columnsFor(sources, metadata, mode);
  const hasCompatibleColumns = columns.some(
    ({ unavailableReason }) => !unavailableReason,
  );
  const columnsMessage = !sources.length
    ? "Select a source in Data to load its columns."
    : inspectionIssue ||
      (inspecting
        ? "Loading columns from the selected sources…"
        : !hasCompatibleColumns
          ? sources.length > 1 && mode === "append"
            ? "The selected sources share no compatible columns. Select one source, append sources with matching columns, or use Join by keys in Data."
            : "No columns were found in the selected data. Choose another source in Data."
          : "");
  const splitColumn = split.kind === "random" ? "" : split.column;
  const currentJob = jobs.find((job) => job.jobId === jobId);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (activeId.current)
        void native.cancel(activeId.current).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    let current = true;
    void native.mlCapabilities().then(
      (value) => {
        if (current) setCapabilities(value);
      },
      (error: unknown) => {
        if (current)
          setCapabilities({
            available: false,
            reason: errorMessage(error),
            protocol: 1,
          });
      },
    );
    return () => {
      current = false;
    };
  }, [capabilityAttempt]);

  useEffect(() => {
    if (!sources.length || sourceIssue) return;
    const abort = new AbortController();
    const inspect = async () => {
      const metadata: Inspections = {};
      let error = "";
      if (prepareSourcesRef.current) {
        try {
          await prepareSourcesRef.current(sources);
        } catch (problem) {
          if (abort.signal.aborted) return;
          error = errorMessage(problem);
        }
      }
      for (const source of sources) {
        if (error) break;
        if (abort.signal.aborted) return;
        try {
          metadata[source.id] = await native.inspectSource(
            source.path,
            source.read_options,
            abort.signal,
          );
        } catch (problem) {
          error = source.alias + " · " + errorMessage(problem);
          break;
        }
      }
      if (!abort.signal.aborted) setInspection({ sources, metadata, error });
    };
    void inspect();
    return () => abort.abort();
  }, [sources, sourceIssue]);

  useEffect(() => {
    let current = true;
    void native.mlHistory(scope).then(
      (value) => {
        if (current) {
          setHistory(value);
          setHistoryError("");
        }
      },
      (error: unknown) => {
        if (current) setHistoryError(errorMessage(error));
      },
    );
    return () => {
      current = false;
    };
  }, [historyAttempt, scope]);

  const effectiveTarget = task === "clustering" ? null : target;
  const targetColumn = columns.find(({ name }) => name === target);
  const evaluationColumn = columns.find(({ name }) => name === splitColumn);
  const issue =
    columnsMessage ||
    (mode === "join" && !validJoins(base, joins, columns)
      ? "Choose compatible, distinct keys for each join."
      : !predictors.length ||
          predictors.length > 100 ||
          predictors.some(
            (value) =>
              !columns.some(
                (column) => column.name === value && !predictorIssue(column),
              ),
          )
        ? "Choose 1–100 predictors from the selected sources."
        : effectiveTarget !== null &&
            (!targetColumn ||
              predictors.includes(target) ||
              targetIssue(targetColumn, task))
          ? "Choose a target column for the selected task."
          : !models.length
            ? "Choose a model to train."
            : !models.every(validModel)
              ? "Check the model parameters."
              : split.kind !== "random" &&
                  (!evaluationColumn ||
                    predictors.includes(splitColumn) ||
                    splitColumn === effectiveTarget ||
                    evaluationIssue(evaluationColumn, split.kind))
                ? "Choose a separate column for the evaluation split."
                : !Number.isInteger(split.test_percent) ||
                    split.test_percent < 10 ||
                    split.test_percent > 50 ||
                    !Number.isInteger(seed) ||
                    seed < 0 ||
                    seed > 4294967295
                  ? "Enter a test percentage from 10 to 50 and a valid random seed."
                  : "");
  const trainingBlockReason = disabled
    ? "Wait for the current workspace operation to finish."
    : capabilities === null
      ? "Checking the local ML service…"
      : !capabilities.available
        ? capabilities.reason || "The local ML service is unavailable."
        : issue;

  const showReport = (value: MlReport) => {
    setExportMessage("");
    setReport(value);
    setRunError("");
    setResultTabVersion((current) => current + 1);
  };

  const start = async () => {
    if (pending.current || disabled || issue || !capabilities?.available)
      return;
    const request: MlRequest = {
      sources: sources.map((source) => ({
        ...source,
        fingerprint: metadata[source.id].fingerprint,
      })),
      combine:
        mode === "join"
          ? { kind: "join", base_id: base, steps: joins }
          : { kind: "append" },
      task,
      predictors: [...predictors],
      target: effectiveTarget,
      split: { ...split },
      seed,
      models: models.map((model) => ({ ...model })),
    };
    pending.current = true;
    historyRequest.current++;
    setBusy(true);
    setRunError("");
    setExportMessage("");
    try {
      await runJob(
        async () => {
          if (!mounted.current)
            throw new Error("The training workspace was closed.");
          const id = await native.startMlTraining(request, scope);
          if (mounted.current) {
            activeId.current = id;
            setJobId(id);
          } else void native.cancel(id).catch(() => undefined);
          return id;
        },
        (job) => {
          if (!mounted.current || activeId.current !== job.jobId) return;
          activeId.current = "";
          pending.current = false;
          historyRequest.current++;
          setBusy(false);
          setCancelling(false);
          const result = mlJobReport(job.result);
          if (result) showReport(result);
          else {
            setRunError(
              job.error?.message ??
                job.message ??
                (job.status === "cancelled"
                  ? "Training cancelled."
                  : "Training returned no valid report."),
            );
            setResultTabVersion((current) => current + 1);
          }
          setHistoryAttempt((current) => current + 1);
        },
      );
    } catch (error) {
      if (!mounted.current) return;
      if (activeId.current)
        void native.cancel(activeId.current).catch(() => undefined);
      activeId.current = "";
      pending.current = false;
      setBusy(false);
      setCancelling(false);
      setRunError(errorMessage(error));
      setResultTabVersion((current) => current + 1);
    }
  };

  const cancel = async () => {
    if (!activeId.current || cancelling) return;
    setCancelling(true);
    try {
      await native.cancel(activeId.current);
    } catch (error) {
      if (activeId.current) setRunError(errorMessage(error));
      setCancelling(false);
    }
  };

  const openRun = async (id: string) => {
    const generation = ++historyRequest.current;
    try {
      const value = await native.mlReport(scope, id);
      if (mounted.current && generation === historyRequest.current)
        showReport(value);
    } catch (error) {
      if (mounted.current && generation === historyRequest.current)
        setHistoryError(errorMessage(error));
    }
  };

  const exportModel = async (index: number) => {
    if (!report || exporting) return;
    setExporting(true);
    setExportMessage("");
    try {
      const name = report.summary.models[index].replace(/_/g, "-") + ".zip";
      const output = await saveFile("Export trained model", name, ["zip"]);
      if (output) {
        await native.exportMlModel(scope, report.summary.id, index, output);
        if (mounted.current) setExportMessage("Model exported.");
      }
    } catch (error) {
      if (mounted.current) setExportMessage(errorMessage(error));
    } finally {
      if (mounted.current) setExporting(false);
    }
  };

  const resetColumns = () => {
    setPredictors([]);
    setTarget("");
    if (split.kind !== "random") setSplit({ ...split, column: "" });
  };
  const historyCount = history?.length ?? 0;
  const pageOffset = Math.min(
    offset,
    Math.max(0, Math.ceil(historyCount / 15) - 1) * 15,
  );
  const historyView = (
    <div className="ml-history">
      {historyError && (
        <p role="alert" className="ml-error">
          {historyError}
        </p>
      )}
      {history === null && !historyError && (
        <p role="status" className="ml-muted">
          Loading history…
        </p>
      )}
      {history?.length === 0 && (
        <p className="ml-muted">Completed training runs will appear here.</p>
      )}
      <ul>
        {history?.slice(pageOffset, pageOffset + 15).map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              className="button secondary"
              onClick={() => void openRun(entry.id)}
            >
              <strong>
                {taskNames[entry.task]} ·{" "}
                {entry.models.map((name) => modelNames[name]).join(", ")}
              </strong>
              <small>
                {new Date(entry.started_unix_ms).toLocaleString()} ·{" "}
                {entry.status}
              </small>
            </button>
          </li>
        ))}
      </ul>
      {historyCount > 15 && (
        <Pager
          label="Training runs"
          offset={pageOffset}
          size={15}
          total={historyCount}
          onPage={setOffset}
        />
      )}
      {historyError && (
        <button
          className="button secondary small"
          onClick={() => setHistoryAttempt((current) => current + 1)}
        >
          Refresh history
        </button>
      )}
    </div>
  );

  return (
    <section className="ml-workbench" aria-label="Machine Learning">
      <div className="ml-performance">
        <WorkflowTabs
          key={resultTabVersion}
          label="Training results"
          tabs={[
            {
              name: "Performance",
              content: (
                <>
                  {runError && (
                    <p className="ml-error" role="alert">
                      {runError}
                    </p>
                  )}
                  {exportMessage && (
                    <p role="status" className="ml-status">
                      {exportMessage}
                    </p>
                  )}
                  {report ? (
                    <MlResults
                      report={report}
                      onExport={(index) => void exportModel(index)}
                      exporting={exporting}
                    />
                  ) : (
                    <div className="ml-empty">
                      <h2>Model performance</h2>
                      <p>
                        Choose your sources and model, then start training to
                        see evaluation results here.
                      </p>
                    </div>
                  )}
                </>
              ),
            },
            { name: "History", content: historyView },
          ]}
        />
      </div>
      <aside className="ml-config" aria-label="Training configuration">
        <fieldset className="ml-config-fields" disabled={busy || disabled}>
          <legend className="ml-visually-hidden">Training setup</legend>
          <WorkflowTabs
            label="Training setup"
            selectedTab={configurationTab}
            onTabChange={setConfigurationTab}
            tabs={[
              {
                name: "Data",
                content: (
                  <MlDataSettings
                    catalog={catalog}
                    sources={sources}
                    sourceStates={sourceStates}
                    onSelect={(ids) => {
                      setSelected(ids);
                      resetColumns();
                    }}
                    mode={mode}
                    onMode={(mode) => {
                      setCombine(mode);
                      resetColumns();
                    }}
                    base={base}
                    onBase={setBaseId}
                    joins={joins}
                    onJoin={(step) =>
                      setJoinDrafts((current) => ({
                        ...current,
                        [step.source_id]: step,
                      }))
                    }
                    onMove={(index, delta) => {
                      const order = joins.map(({ source_id }) => source_id);
                      [order[index], order[index + delta]] = [
                        order[index + delta],
                        order[index],
                      ];
                      setJoinOrder(order);
                    }}
                    columns={columns}
                    predictors={predictors}
                    onPredictors={setPredictors}
                    excluded={{
                      target: effectiveTarget ?? "",
                      evaluation: splitColumn,
                    }}
                    inspecting={inspecting}
                    issue={inspectionIssue}
                    emptyColumnsMessage={columnsMessage}
                    sourceSelectionRef={sourceSelection}
                  />
                ),
              },
              {
                name: "Models",
                content: (
                  <MlModelSettings
                    task={task}
                    onTask={(next) => {
                      setTask(next);
                      setTarget("");
                      setModels([]);
                    }}
                    columns={columns}
                    target={target}
                    splitColumn={splitColumn}
                    onTarget={(name) => {
                      setTarget(name);
                      setPredictors((current) =>
                        current.filter((value) => value !== name),
                      );
                    }}
                    models={models}
                    onModels={setModels}
                    columnsMessage={columnsMessage}
                    onChooseSources={() => {
                      setConfigurationTab("Data");
                      requestAnimationFrame(() =>
                        sourceSelection.current?.focus(),
                      );
                    }}
                  />
                ),
              },
              {
                name: "Evaluation",
                content: (
                  <MlEvaluationSettings
                    task={task}
                    split={split}
                    seed={seed}
                    columns={columns}
                    target={effectiveTarget ?? ""}
                    onSplit={(next) => {
                      setSplit(next);
                      if (next.kind !== "random")
                        setPredictors((current) =>
                          current.filter((value) => value !== next.column),
                        );
                    }}
                    onSeed={setSeed}
                  />
                ),
              },
            ]}
          />
        </fieldset>
        <div className="ml-actions">
          {busy ? (
            <>
              <p className="ml-status" role="status">
                {cancelling
                  ? "Cancelling…"
                  : (currentJob?.message ??
                    (currentJob?.status === "queued"
                      ? "Training queued…"
                      : "Starting training…"))}
              </p>
              <button
                type="button"
                className="button secondary"
                disabled={cancelling || !jobId}
                onClick={() => void cancel()}
              >
                <Square size={14} /> Cancel training
              </button>
            </>
          ) : (
            <>
              <p id={trainingStatusId} className="ml-muted" role="status">
                {trainingBlockReason}
              </p>
              {capabilities && !capabilities.available && (
                <button
                  type="button"
                  className="button secondary small"
                  onClick={() => {
                    setCapabilities(null);
                    setCapabilityAttempt((current) => current + 1);
                  }}
                >
                  Check again
                </button>
              )}
              <span
                className="ml-train-action"
                title={trainingBlockReason || undefined}
              >
                <button
                  type="button"
                  className="button primary"
                  disabled={Boolean(trainingBlockReason)}
                  aria-describedby={
                    trainingBlockReason ? trainingStatusId : undefined
                  }
                  onClick={() => void start()}
                >
                  <Play size={14} />{" "}
                  {models.length > 1 ? "Train models" : "Train model"}
                </button>
              </span>
            </>
          )}
        </div>
      </aside>
    </section>
  );
}
