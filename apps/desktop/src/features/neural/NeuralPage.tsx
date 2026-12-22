import { useEffect, useRef, useState } from "react";
import { native, saveFile } from "../../shared/native/commands";
import { errorMessage } from "../../shared/native/decode";
import {
  neuralNative,
  neuralRunId,
  type NeuralCapabilities,
  type NeuralDataOptions,
  type NeuralDevice,
  type NeuralEngine,
  type NeuralEpoch,
  type NeuralLayer,
  type NeuralPartitions,
  type NeuralReport,
  type NeuralRequest,
  type NeuralScope,
  type NeuralSummary,
  type NeuralTask,
  type NeuralTraining,
} from "../../shared/native/neural";
import type {
  CatalogEntry,
  JobUpdate,
  SourceMetadata,
} from "../../shared/native/types";
import { WorkflowTabs } from "../../shared/ui/WorkflowTabs";
import { NeuralArchitecture } from "./NeuralArchitecture";
import {
  dataTechniquesError,
  KMeansSettings,
  OverfittingSettings,
} from "./NeuralDataTechniques";
import { NeuralMetrics } from "./NeuralMetrics";
import { NeuralScoring } from "./NeuralScoring";
import {
  DataSettings,
  NetworkSettings,
  TrainingSettings,
  engineLabel,
  isTextType,
  settingsError,
  taskLabel,
} from "./NeuralSettings";
import "./neural.css";

const defaultTraining: NeuralTraining = {
  optimizer: "adam",
  learning_rate: 0.001,
  epochs: 30,
  batch_size: 32,
  seed: 42,
  validation_percent: 15,
  test_percent: 15,
};
const defaultDataOptions: NeuralDataOptions = {
  k_means: null,
  overfitting: null,
};
type Inspection = {
  source: CatalogEntry;
  metadata: SourceMetadata | null;
  error: string;
};
type LiveRun = {
  request: NeuralRequest;
  jobId: string | null;
  phase:
    | "starting"
    | "queued"
    | "preparing"
    | "training"
    | "evaluating"
    | "cancelling"
    | "finished";
  epochs: NeuralEpoch[];
  partitions: NeuralPartitions | null;
  device: NeuralDevice | null;
};
type LabProps = {
  catalog: CatalogEntry[];
  scope: NeuralScope;
  disabled: boolean;
  prepareSource: (source: CatalogEntry) => Promise<void>;
  runJob: (
    start: () => Promise<string>,
    accept: (job: JobUpdate) => void,
  ) => Promise<string>;
  runScoringJob: (
    start: () => Promise<string>,
    accept: (job: JobUpdate) => void,
  ) => Promise<string>;
};

export function NeuralPage({
  catalog,
  scope,
  disabled,
  prepareSource,
  runJob,
  runScoringJob,
}: LabProps) {
  const [sourceId, setSourceId] = useState("");
  const [task, setTask] = useState<NeuralTask>("classification");
  const [target, setTarget] = useState("");
  const [predictors, setPredictors] = useState<string[]>([]);
  const [layers, setLayers] = useState<NeuralLayer[]>([
    { units: 64, activation: "relu" },
    { units: 32, activation: "relu" },
  ]);
  const [engine, setEngine] = useState<NeuralEngine>("pytorch");
  const [device, setDevice] = useState("auto");
  const [settings, setSettings] = useState(defaultTraining);
  const [dataOptions, setDataOptions] = useState(defaultDataOptions);
  const [leftTab, setLeftTab] = useState("Architecture");
  const [rightTab, setRightTab] = useState("Data");
  const [selected, setSelected] = useState(0);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [probe, setProbe] = useState<{
    engine: NeuralEngine;
    attempt: number;
    capabilities: NeuralCapabilities | null;
    error: string;
  } | null>(null);
  const [probeAttempt, setProbeAttempt] = useState(0);
  const [live, setLive] = useState<LiveRun | null>(null);
  const [report, setReport] = useState<NeuralReport | null>(null);
  const [history, setHistory] = useState<NeuralSummary[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [reportLoading, setReportLoading] = useState(false);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState("");
  const [scoring, setScoring] = useState(false);
  const [scoringEngine, setScoringEngine] = useState<{
    engine: NeuralEngine;
    capabilities: NeuralCapabilities | null;
  } | null>(null);
  const prepareRef = useRef(prepareSource);
  const probes = useRef(new Map<NeuralEngine, Promise<NeuralCapabilities>>());
  const generation = useRef(0);
  const reportGeneration = useRef(0);
  const mounted = useRef(false);
  const pending = useRef(false);
  prepareRef.current = prepareSource;

  const source = catalog.find((entry) => entry.id === sourceId);
  const currentInspection = inspection?.source === source ? inspection : null;
  const metadata = currentInspection?.metadata ?? null;
  const currentProbe =
    probe?.engine === engine && probe.attempt === probeAttempt ? probe : null;
  const capabilities = currentProbe?.capabilities ?? null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!source) return;
    const abort = new AbortController();
    void (async () => {
      try {
        await prepareRef.current(source);
        if (abort.signal.aborted) return;
        const result = await native.inspectSource(
          source.path,
          source.read_options,
          abort.signal,
        );
        if (!abort.signal.aborted)
          setInspection({ source, metadata: result, error: "" });
      } catch (problem) {
        if (!abort.signal.aborted)
          setInspection({
            source,
            metadata: null,
            error: errorMessage(problem),
          });
      }
    })();
    return () => abort.abort();
  }, [source]);

  useEffect(() => {
    let current = true;
    const inFlight = probes.current;
    let request = inFlight.get(engine);
    if (!request) {
      request = neuralNative
        .capabilities(engine)
        .finally(() => inFlight.delete(engine));
      inFlight.set(engine, request);
    }
    void request.then(
      (value) => {
        if (current)
          setProbe({
            engine,
            attempt: probeAttempt,
            capabilities: value,
            error: value.error ?? "",
          });
      },
      (problem: unknown) => {
        if (current)
          setProbe({
            engine,
            attempt: probeAttempt,
            capabilities: null,
            error: errorMessage(problem),
          });
      },
    );
    return () => {
      current = false;
    };
  }, [engine, probeAttempt]);

  const scoredEngine = report?.outcome ? report.request.engine : null;
  useEffect(() => {
    if (!scoredEngine) return;
    let current = true;
    const inFlight = probes.current;
    let request = inFlight.get(scoredEngine);
    if (!request) {
      request = neuralNative
        .capabilities(scoredEngine)
        .finally(() => inFlight.delete(scoredEngine));
      inFlight.set(scoredEngine, request);
    }
    void request.then(
      (value) => {
        if (current)
          setScoringEngine({ engine: scoredEngine, capabilities: value });
      },
      () => {
        if (current)
          setScoringEngine({ engine: scoredEngine, capabilities: null });
      },
    );
    return () => {
      current = false;
    };
  }, [scoredEngine]);

  useEffect(() => {
    let current = true;
    void neuralNative.history(scope).then(
      (value) => {
        if (current) {
          setHistory(value);
          setHistoryError("");
        }
      },
      (problem: unknown) => {
        if (current) setHistoryError(errorMessage(problem));
      },
    );
    return () => {
      current = false;
    };
  }, [scope, historyAttempt]);

  const busy = live !== null && live.phase !== "finished";
  const showing = report?.request ?? live?.request;
  const visibleLayers = showing?.hidden_layers ?? layers;
  const visibleTask = showing?.task ?? task;
  const visibleDataOptions = showing
    ? (showing.data_options ?? defaultDataOptions)
    : dataOptions;
  const usingDataTechniques =
    dataOptions.k_means !== null || dataOptions.overfitting !== null;
  const usingTextPredictors = predictors.some((name) =>
    metadata?.columns.some(
      ([column, dtype]) => column === name && isTextType(dtype),
    ),
  );
  const visiblePartitions = report
    ? report.partitions
    : (live?.partitions ?? null);
  const visibleDevice = report ? report.device : live?.device;
  const locked = live !== null || report !== null || reportLoading || disabled;
  const invalid =
    settingsError(layers, settings) || dataTechniquesError(dataOptions);
  const readyDevice =
    device === "auto" || capabilities?.devices.some(({ id }) => id === device);
  const issue = !source
    ? "Choose a catalog source."
    : !metadata
      ? "Read the source columns before training."
      : !target || !predictors.length
        ? "Choose a target and at least one predictor."
        : [target, ...predictors].some(
              (name) => !metadata.columns.some(([column]) => column === name),
            )
          ? "Some selected columns are no longer in the source. Review the target and predictors."
          : !capabilities?.version
            ? currentProbe?.error || "Checking the selected engine…"
            : !readyDevice
              ? "Choose an available device."
              : usingDataTechniques && capabilities.data_techniques === false
                ? "Update the Cassandra worker to use data techniques."
                : usingTextPredictors && capabilities.text_predictors !== true
                  ? "Update the Cassandra worker to use text predictors."
                  : invalid;

  async function loadReport(runId: string) {
    const token = ++reportGeneration.current;
    setReportLoading(true);
    setExportMessage("");
    try {
      const result = await neuralNative.report(scope, runId);
      if (!mounted.current || token !== reportGeneration.current) return;
      setReport(result);
      setSelected(0);
      setLeftTab("Metrics");
      if (result.error) setError(result.error);
    } catch (problem) {
      if (mounted.current && token === reportGeneration.current)
        setError(errorMessage(problem));
    } finally {
      if (mounted.current && token === reportGeneration.current)
        setReportLoading(false);
    }
  }

  async function handleTrain() {
    if (pending.current || locked || issue || !source || !metadata) return;
    pending.current = true;
    const token = ++generation.current;
    const current = () => mounted.current && token === generation.current;
    const request: NeuralRequest = {
      engine,
      device,
      task,
      source: { ...source, fingerprint: metadata.fingerprint },
      predictors,
      target,
      hidden_layers: layers,
      training: settings,
      ...(usingDataTechniques ? { data_options: dataOptions } : {}),
    };
    setError("");
    setExportMessage("");
    setLive({
      request,
      jobId: null,
      phase: "starting",
      epochs: [],
      partitions: null,
      device: null,
    });
    setLeftTab("Metrics");
    let jobId: string | null = null;
    try {
      await runJob(
        async () => {
          if (!current()) throw new Error("The neural workspace was closed.");
          jobId = await neuralNative.start(
            request,
            scope,
            (event) => {
              if (!current()) return;
              setLive((previous) => {
                if (!previous || previous.phase === "finished") return previous;
                const stage = (phase: LiveRun["phase"]) =>
                  previous.phase === "cancelling" ? "cancelling" : phase;
                switch (event.kind) {
                  case "device":
                    return {
                      ...previous,
                      phase: stage("preparing"),
                      device: event.device,
                    };
                  case "prepared":
                    return {
                      ...previous,
                      phase: stage("training"),
                      partitions: event,
                    };
                  case "epoch":
                    return event.epoch === previous.epochs.length + 1
                      ? {
                          ...previous,
                          phase: stage("training"),
                          epochs: [...previous.epochs, event],
                        }
                      : previous;
                  case "evaluating":
                    return { ...previous, phase: stage("evaluating") };
                }
              });
            },
            (problem) => {
              if (current()) setError(errorMessage(problem));
            },
          );
          if (current())
            setLive(
              (previous) =>
                previous && {
                  ...previous,
                  jobId,
                  phase:
                    previous.phase === "starting" ? "queued" : previous.phase,
                },
            );
          return jobId;
        },
        (job) => {
          if (
            !current() ||
            job.kind !== "neural_training" ||
            job.jobId !== jobId
          )
            return;
          pending.current = false;
          setLive((previous) => previous && { ...previous, phase: "finished" });
          setHistoryAttempt((value) => value + 1);
          const id = neuralRunId(job.result);
          if (id) void loadReport(id);
          else
            setError(
              job.error?.message ??
                job.message ??
                "Training returned no saved report.",
            );
        },
      );
    } catch (problem) {
      if (jobId) void native.cancel(jobId).catch(() => undefined);
      if (!current()) return;
      pending.current = false;
      setLive((previous) => previous && { ...previous, phase: "finished" });
      setError(errorMessage(problem));
    }
  }

  async function handleCancel() {
    if (!live?.jobId || !busy || live.phase === "cancelling") return;
    const id = live.jobId;
    const phase = live.phase;
    setLive({ ...live, phase: "cancelling" });
    try {
      await native.cancel(id);
    } catch (problem) {
      if (!mounted.current) return;
      setLive((previous) =>
        previous?.jobId === id && previous.phase === "cancelling"
          ? { ...previous, phase }
          : previous,
      );
      setError(errorMessage(problem));
    }
  }

  async function handleExport() {
    if (!report?.outcome || exporting) return;
    setExporting(true);
    setExportMessage("");
    try {
      const path = await saveFile("Export neural model", "neural-model.zip", [
        "zip",
      ]);
      if (path !== null) {
        await neuralNative.exportModel(scope, report.summary.id, path);
        if (mounted.current) setExportMessage("Model exported.");
      }
    } catch (problem) {
      if (mounted.current) setError(errorMessage(problem));
    } finally {
      if (mounted.current) setExporting(false);
    }
  }

  const chooseLayer = (index: number) => {
    setSelected(index);
    if (index >= 0 && index < visibleLayers.length) setRightTab("Network");
  };
  const addLayer = () => {
    if (locked || layers.length >= 8) return;
    const index = Math.min(layers.length, selected + 1);
    setLayers([
      ...layers.slice(0, index),
      { units: 32, activation: "relu" },
      ...layers.slice(index),
    ]);
    chooseLayer(index);
    setRightTab("Network");
  };
  const moveLayer = (offset: -1 | 1) => {
    const to = selected + offset;
    if (locked || !layers[selected] || !layers[to]) return;
    const updated = [...layers];
    [updated[selected], updated[to]] = [updated[to], updated[selected]];
    setLayers(updated);
    chooseLayer(to);
  };
  const returnToDraft = () => {
    setReport(null);
    setLive(null);
    setError("");
    setSelected(0);
    setLeftTab("Architecture");
  };
  const reuseSettings = () => {
    if (!report) return;
    const { request } = report;
    const available = catalog.some(({ id }) => id === request.source.id);
    returnToDraft();
    setSourceId(available ? request.source.id : "");
    setTask(request.task);
    setTarget(available ? request.target : "");
    setPredictors(available ? request.predictors : []);
    setLayers(request.hidden_layers.map((layer) => ({ ...layer })));
    setEngine(request.engine);
    setDevice(request.device);
    setSettings({ ...request.training });
    setDataOptions({
      k_means: request.data_options?.k_means ?? null,
      overfitting: request.data_options?.overfitting ?? null,
    });
    if (!available)
      setError(
        `${request.source.alias} is no longer in the catalog. Choose a source to train with these settings.`,
      );
  };
  const stageLabel = {
    starting: "Starting training",
    queued: "Queued",
    preparing: "Preparing data",
    training: "Training",
    evaluating: "Evaluating test data",
    cancelling: "Cancellation requested",
    finished: "Training ended",
  };

  return (
    <div className="neural-workbench">
      <WorkflowTabs
        label="Neural network views"
        selectedTab={leftTab}
        onTabChange={setLeftTab}
        tabs={[
          {
            name: "Architecture",
            unmount: true,
            content: (
              <NeuralArchitecture
                layers={visibleLayers}
                inputs={
                  (showing?.predictors.length ?? predictors.length) +
                  Math.max(0, visibleDataOptions.k_means?.clusters ?? 0)
                }
                hasClusterFeatures={visibleDataOptions.k_means !== null}
                dropoutRate={visibleDataOptions.overfitting?.dropout_rate ?? 0}
                outputs={
                  visibleTask === "regression"
                    ? 1
                    : (visiblePartitions?.labels.length ?? null)
                }
                classification={visibleTask === "classification"}
                selected={selected}
                weights={report?.outcome?.weights}
                editable={!locked}
                onSelect={chooseLayer}
                onAdd={addLayer}
                onMove={moveLayer}
                onRemove={() => {
                  if (locked || !layers[selected] || layers.length <= 1) return;
                  setLayers(layers.filter((_, index) => index !== selected));
                  setSelected(Math.min(selected, layers.length - 2));
                }}
              />
            ),
          },
          {
            name: "Metrics",
            unmount: true,
            content: (
              <NeuralMetrics
                task={visibleTask}
                epochs={report?.epochs ?? live?.epochs ?? []}
                partitions={visiblePartitions}
                evaluation={report?.outcome?.evaluation}
                selection={report?.outcome?.selection}
              />
            ),
          },
        ]}
      />
      <div className="neural-inspector">
        <WorkflowTabs
          label="Neural network settings"
          selectedTab={rightTab}
          onTabChange={setRightTab}
          tabs={[
            {
              name: "Data",
              content: (
                <WorkflowTabs
                  label="Neural data settings"
                  tabs={[
                    {
                      name: "Dataset",
                      content: showing ? (
                        <dl className="neural-settings neural-run-data">
                          <div>
                            <dt>Catalog source</dt>
                            <dd>{showing.source.alias}</dd>
                          </div>
                          <div>
                            <dt>Task</dt>
                            <dd>{taskLabel[showing.task]}</dd>
                          </div>
                          <div>
                            <dt>Target</dt>
                            <dd>{showing.target}</dd>
                          </div>
                          <div>
                            <dt>Predictors ({showing.predictors.length})</dt>
                            <dd>{showing.predictors.join(", ")}</dd>
                          </div>
                        </dl>
                      ) : (
                        <fieldset
                          className="neural-settings-fieldset"
                          disabled={locked}
                        >
                          <DataSettings
                            catalog={catalog}
                            sourceId={sourceId}
                            metadata={metadata}
                            task={task}
                            target={target}
                            predictors={predictors}
                            busy={Boolean(source && !currentInspection)}
                            error={currentInspection?.error ?? ""}
                            onSource={(id) => {
                              setSourceId(id);
                              setTarget("");
                              setPredictors([]);
                            }}
                            onTask={(value) => {
                              setTask(value);
                              setTarget("");
                            }}
                            onTarget={(value) => {
                              setTarget(value);
                              setPredictors((items) =>
                                items.filter((name) => name !== value),
                              );
                            }}
                            onPredictor={(name) =>
                              setPredictors((items) =>
                                items.includes(name)
                                  ? items.filter((item) => item !== name)
                                  : [...items, name],
                              )
                            }
                          />
                        </fieldset>
                      ),
                    },
                    {
                      name: "K-means",
                      content: (
                        <fieldset
                          className="neural-settings-fieldset"
                          disabled={locked}
                        >
                          <KMeansSettings
                            settings={visibleDataOptions.k_means}
                            onChange={(k_means) =>
                              setDataOptions((current) => ({
                                ...current,
                                k_means,
                              }))
                            }
                          />
                        </fieldset>
                      ),
                    },
                    {
                      name: "Overfitting prevention",
                      content: (
                        <fieldset
                          className="neural-settings-fieldset"
                          disabled={locked}
                        >
                          <OverfittingSettings
                            settings={visibleDataOptions.overfitting}
                            onChange={(overfitting) =>
                              setDataOptions((current) => ({
                                ...current,
                                overfitting,
                              }))
                            }
                          />
                        </fieldset>
                      ),
                    },
                  ]}
                />
              ),
            },
            {
              name: "Network",
              content: (
                <fieldset
                  className="neural-settings-fieldset"
                  disabled={locked}
                >
                  <NetworkSettings
                    index={selected}
                    layers={visibleLayers}
                    onEdit={(layer) =>
                      setLayers((items) =>
                        items.map((item, index) =>
                          index === selected ? layer : item,
                        ),
                      )
                    }
                  />
                </fieldset>
              ),
            },
            {
              name: "Training",
              content: (
                <fieldset
                  className="neural-settings-fieldset"
                  disabled={locked}
                >
                  <TrainingSettings
                    engine={showing?.engine ?? engine}
                    device={showing?.device ?? device}
                    capabilities={
                      report
                        ? {
                            engine: report.request.engine,
                            version: report.version,
                            devices: report.device ? [report.device] : [],
                            error: null,
                          }
                        : capabilities
                    }
                    checking={!report && !currentProbe}
                    error={report ? "" : (currentProbe?.error ?? "")}
                    settings={showing?.training ?? settings}
                    onEngine={(value) => {
                      setEngine(value);
                      setDevice("auto");
                    }}
                    onDevice={setDevice}
                    onSettings={setSettings}
                    onProbe={() => setProbeAttempt((value) => value + 1)}
                  />
                </fieldset>
              ),
            },
            {
              name: "Score",
              content: (
                <NeuralScoring
                  catalog={catalog}
                  report={report}
                  scope={scope}
                  disabled={disabled || reportLoading || exporting}
                  scoringAvailable={
                    report && scoringEngine?.engine === report.request.engine
                      ? scoringEngine.capabilities?.scoring
                      : undefined
                  }
                  prepareSource={prepareSource}
                  runJob={runScoringJob}
                  onBusy={setScoring}
                />
              ),
            },
            {
              name: "History",
              content: (
                <div className="neural-history">
                  {historyError && (
                    <p role="alert" className="neural-error">
                      {historyError}
                    </p>
                  )}
                  {!history && !historyError && (
                    <p role="status">Loading history…</p>
                  )}
                  {history?.length === 0 && (
                    <p>Completed runs will appear here.</p>
                  )}
                  {history?.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      className="button secondary"
                      disabled={busy || disabled || exporting || scoring}
                      aria-pressed={report?.summary.id === entry.id}
                      onClick={() => {
                        setError("");
                        void loadReport(entry.id);
                      }}
                    >
                      <strong>
                        {entry.source_alias} · {taskLabel[entry.task]}
                      </strong>
                      <small>
                        {engineLabel[entry.engine]} · {entry.status} ·{" "}
                        {new Date(entry.started_unix_ms).toLocaleString()}
                      </small>
                    </button>
                  ))}
                </div>
              ),
            },
          ]}
        />
        <div className="neural-run-controls">
          {report && (
            <p>
              {engineLabel[report.summary.engine]}
              {report.version ? " " + report.version : ""} ·{" "}
              {report.summary.status}
            </p>
          )}
          {busy && live && <p role="status">{stageLabel[live.phase]}</p>}
          {visibleDevice && <p>Device {visibleDevice.label}</p>}
          {busy && live && (
            <p>
              Epoch {live.epochs.length} of {live.request.training.epochs}
            </p>
          )}
          {reportLoading && <p role="status">Loading run…</p>}
          {error && (
            <p role="alert" className="neural-error">
              {error}
            </p>
          )}
          {exportMessage && <p role="status">{exportMessage}</p>}
          {!busy && !report && !reportLoading && issue && !error && (
            <p>{issue}</p>
          )}
          <div className="neural-run-buttons">
            <button
              type="button"
              className="button primary"
              disabled={locked || Boolean(issue)}
              onClick={() => void handleTrain()}
            >
              Train
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={
                disabled || !busy || !live.jobId || live.phase === "cancelling"
              }
              onClick={() => void handleCancel()}
            >
              Cancel
            </button>
            {report?.outcome && (
              <button
                type="button"
                className="button secondary"
                disabled={disabled || exporting || reportLoading}
                onClick={() => void handleExport()}
              >
                Export model
              </button>
            )}
            {report && !busy && (
              <button
                type="button"
                className="button secondary"
                disabled={disabled || exporting || reportLoading || scoring}
                onClick={reuseSettings}
              >
                Reuse settings
              </button>
            )}
            {!busy && (report || live) && (
              <button
                type="button"
                className="button secondary"
                disabled={disabled || exporting || reportLoading || scoring}
                onClick={returnToDraft}
              >
                Back to draft
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
