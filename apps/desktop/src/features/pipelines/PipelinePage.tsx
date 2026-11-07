import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Braces,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FolderOpen,
  HardDrive,
  LayoutList,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  Redo2,
  Save,
  Undo2,
  Workflow,
} from "lucide-react";
import {
  chooseFile,
  chooseDirectory,
  DATA_EXTENSIONS,
  native,
  saveFile,
} from "../../shared/native/commands";
import { isPipeline } from "../../shared/native/decode";
import {
  defaultReadOptions,
  type JobUpdate,
  type PipelineConfig,
  type TableInput,
  type CatalogEntry,
} from "../../shared/native/types";
import { JsonEditor } from "../../shared/ui/JsonEditor";
import { PageItems } from "../../shared/ui/WorkflowPaging";
import { useTableCapacity } from "../../shared/ui/useTableCapacity";
import { historyReducer, type History, type HistoryAction } from "./history";
import { PipelineCanvas } from "./PipelineCanvas";
import { AddPipelineStep, PipelineInspector } from "./PipelineInspector";
import {
  fileName,
  operationDefault,
  operationDetail,
  operationLabel,
  pipelineIssues,
  pipelineOutputs,
  updateOutput,
  withOutputs,
  insertSharedStep,
  removeSharedStep,
  type PipelineSelection,
} from "./pipelineModel";
import "./pipelines.css";

export { operationDefault } from "./pipelineModel";
type View = "canvas" | "recipe" | "json";

export function PipelinePage({
  pipeline,
  onChange,
  onRun,
  results,
  onError,
  onSaved,
  job,
  onCancel,
  busy = false,
  catalog = [],
  sourceStates = {},
}: {
  pipeline: PipelineConfig;
  onChange: (value: PipelineConfig) => void;
  onRun: () => void;
  results: ReactNode;
  onError: (error: unknown) => void;
  onSaved: (path: string) => void;
  job?: JobUpdate;
  onCancel?: (jobId: string) => void;
  busy?: boolean;
  catalog?: CatalogEntry[];
  sourceStates?: Record<string, string>;
}) {
  const [history, setHistory] = useState<History<PipelineConfig>>({
    past: [],
    present: pipeline,
    future: [],
  });
  const [savedFile, setSavedFile] = useState<{
    path: string;
    snapshot: string;
  } | null>(null);
  const [selection, setSelection] = useState<PipelineSelection>({
    kind: "source",
    index: 0,
  });
  const [view, setView] = useState<View>("canvas");
  const { ref: recipeRef, capacity: recipeCapacity } = useTableCapacity(
    view,
    72,
    38,
  );
  const [showTools, setShowTools] = useState(true),
    [showInspector, setShowInspector] = useState(true),
    [showResults, setShowResults] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const current = useRef(pipeline),
    mounted = useRef(true);
  current.current = pipeline;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const activeHistory =
    history.present === pipeline
      ? history
      : { past: [], present: pipeline, future: [] };
  const historyRef = useRef(activeHistory);
  historyRef.current = activeHistory;
  const activeSelection: PipelineSelection =
    selection.kind === "operation" && !pipeline.transformations[selection.index]
      ? { kind: "prepare" }
      : selection.kind === "branch" &&
          !pipelineOutputs(pipeline)[selection.output]?.transformations[
            selection.index
          ]
        ? { kind: "output", index: 0 }
        : selection.kind === "output" &&
            !pipelineOutputs(pipeline)[selection.index ?? 0]
          ? { kind: "output", index: 0 }
          : selection.kind === "source" && !pipeline.sources[selection.index]
            ? { kind: "source", index: 0 }
            : selection;
  const issues = pipelineIssues(pipeline),
    hasSource = pipeline.sources.length > 0;
  const activeJob =
    job?.status === "running" || job?.status === "queued" ? job : undefined;
  const isRunning = busy || !!activeJob;
  const hasChanges =
    !!savedFile && savedFile.snapshot !== JSON.stringify(pipeline);
  const activeStep =
    activeSelection.kind === "source"
      ? "connect"
      : activeSelection.kind === "output"
        ? "output"
        : activeSelection.kind === "review"
          ? "review"
          : "prepare";
  const commit = (action: HistoryAction<PipelineConfig>) => {
    const next = historyReducer(historyRef.current, action);
    historyRef.current = next;
    setHistory(next);
    current.current = next.present;
    onChange(next.present);
  };
  const edit = (next: PipelineConfig) => commit({ type: "edit", value: next });
  const handleSelect = (next: PipelineSelection) => {
    setSelection(next);
    setShowInspector(true);
    setView((currentView) => (currentView === "json" ? "canvas" : currentView));
  };
  const fileAction = async (action: () => Promise<void>) => {
    if (fileBusy) return;
    setFileBusy(true);
    try {
      await action();
    } catch (error) {
      if (mounted.current) onError(error);
    } finally {
      if (mounted.current) setFileBusy(false);
    }
  };
  const handleChooseSource = (index = 0) =>
    void fileAction(async () => {
      const path = await chooseFile("Choose pipeline source", DATA_EXTENSIONS);
      if (!path || !mounted.current) return;
      const latest = current.current,
        source = latest.sources[index];
      const next: TableInput = source
        ? { ...source, path }
        : {
            name:
              fileName(path)
                .replace(/\.[^.]+$/, "")
                .replace(/[^a-zA-Z0-9_]/g, "_") || "source_1",
            path,
            read_options: defaultReadOptions(),
          };
      edit({
        ...latest,
        sources: source
          ? latest.sources.map((value, i) => (i === index ? next : value))
          : [next],
      });
      handleSelect({ kind: "source", index: source ? index : 0 });
    });
  const handleImport = () =>
    void fileAction(async () => {
      const path = await chooseFile("Import pipeline", ["json", "yaml", "yml"]);
      if (!path || !mounted.current) return;
      const next = await native.readPipeline(path);
      if (!mounted.current) return;
      edit(next);
      setSavedFile({ path, snapshot: JSON.stringify(next) });
      handleSelect({ kind: "source", index: 0 });
    });
  const handleSave = () =>
    void fileAction(async () => {
      const snapshot = current.current;
      const path =
        savedFile?.path ||
        (await saveFile(
          "Save pipeline",
          `${snapshot.name || "pipeline"}.yaml`,
          ["yaml", "yml", "json"],
        ));
      if (!path || !mounted.current) return;
      await native.writePipeline(path, snapshot);
      if (!mounted.current) return;
      setSavedFile({ path, snapshot: JSON.stringify(snapshot) });
      onSaved(path);
    });
  const handleChooseOutput = (
    index = activeSelection.kind === "output"
      ? (activeSelection.index ?? 0)
      : 0,
  ) =>
    void fileAction(async () => {
      const output = pipelineOutputs(current.current)[index];
      const path = output.partition_by.length
        ? await chooseDirectory("Choose partitioned output directory")
        : await saveFile(
            "Pipeline output",
            output.path ||
              `${output.name.replace(/[^a-zA-Z0-9_-]/g, "_")}.parquet`,
            ["parquet"],
          );
      if (path && mounted.current) {
        const latest = current.current;
        edit(updateOutput(latest, index, { path }));
      }
    });
  const handleChooseContract = (
    index = activeSelection.kind === "output"
      ? (activeSelection.index ?? 0)
      : 0,
  ) =>
    void fileAction(async () => {
      const contract = await chooseFile("Choose output contract", [
        "yaml",
        "yml",
        "json",
      ]);
      if (
        contract &&
        mounted.current &&
        pipelineOutputs(current.current)[index]?.quality
      ) {
        const latest = current.current;
        edit(
          updateOutput(latest, index, {
            quality: {
              contract,
              mode: pipelineOutputs(latest)[index].quality?.mode ?? "enforce",
            },
          }),
        );
      }
    });
  const handleAddOperation = (action: string) => {
    if (!hasSource) return;
    edit({
      ...pipeline,
      transformations: [...pipeline.transformations, operationDefault(action)],
    });
    handleSelect({ kind: "operation", index: pipeline.transformations.length });
  };
  const handleProjectSource = (id: string) => {
    const entry = catalog.find((value) => value.id === id);
    if (!entry || ["changed", "missing"].includes(sourceStates[entry.id]))
      return;
    const index = activeSelection.kind === "source" ? activeSelection.index : 0;
    const latest = current.current,
      previous = latest.sources[index];
    const next: TableInput = {
      name: previous?.name || entry.alias,
      path: entry.path,
      read_options: entry.read_options,
    };
    edit({
      ...latest,
      sources: previous
        ? latest.sources.map((value, i) => (i === index ? next : value))
        : [next],
    });
    handleSelect({ kind: "source", index: previous ? index : 0 });
  };
  const handleAddOutput = (fromStep: number | null = null) => {
    const latest = current.current,
      outputs = pipelineOutputs(latest);
    let name = `Output ${outputs.length + 1}`;
    for (
      let suffix = outputs.length + 1;
      outputs.some((output) => output.name === name);
      suffix++
    )
      name = `Output ${suffix + 1}`;
    edit(
      withOutputs(latest, [
        ...outputs,
        {
          name,
          path: "",
          compression: "uncompressed",
          partition_by: [],
          from_step: fromStep,
          transformations: [],
        },
      ]),
    );
    handleSelect({ kind: "output", index: outputs.length });
  };
  const handleGraphAdd = (action: string, at: PipelineSelection) => {
    const latest = current.current;
    if (at.kind === "branch" || at.kind === "output") {
      const index = at.kind === "branch" ? at.output : (at.index ?? 0);
      const output = pipelineOutputs(latest)[index];
      const position =
        at.kind === "branch" ? at.index + 1 : output.transformations.length;
      edit(
        updateOutput(latest, index, {
          transformations: [
            ...output.transformations.slice(0, position),
            operationDefault(action),
            ...output.transformations.slice(position),
          ],
        }),
      );
      setSelection({ kind: "branch", output: index, index: position });
    } else {
      const position =
        at.kind === "source"
          ? 0
          : at.kind === "operation"
            ? at.index + 1
            : latest.transformations.length;
      edit(insertSharedStep(latest, position, operationDefault(action)));
      setSelection({ kind: "operation", index: position });
    }
  };
  const handleGraphRemove = (at: PipelineSelection) => {
    const latest = current.current;
    if (at.kind === "operation") edit(removeSharedStep(latest, at.index));
    if (at.kind === "branch")
      edit(
        updateOutput(latest, at.output, {
          transformations: pipelineOutputs(latest)[
            at.output
          ].transformations.filter((_, index) => index !== at.index),
        }),
      );
    if (at.kind === "output" && pipelineOutputs(latest).length > 1)
      edit(
        withOutputs(
          latest,
          pipelineOutputs(latest).filter(
            (_, index) => index !== (at.index ?? 0),
          ),
        ),
      );
    setSelection({ kind: "review" });
  };
  const projectPicker = (label: string) => (
    <label>
      {label}
      <select
        value=""
        aria-label={label}
        onChange={(event) => handleProjectSource(event.target.value)}
        disabled={fileBusy || isRunning}
      >
        <option value="">Choose a loaded CSV</option>
        {catalog
          .filter((entry) => /\.csv$/i.test(entry.path))
          .map((entry) => (
            <option
              key={entry.id}
              value={entry.id}
              disabled={["changed", "missing"].includes(sourceStates[entry.id])}
            >
              {entry.alias}
              {["changed", "missing"].includes(sourceStates[entry.id])
                ? " (unavailable)"
                : ""}
            </option>
          ))}
      </select>
    </label>
  );
  const inspector = (
    at: PipelineSelection,
    onNavigate?: (selection: PipelineSelection) => void,
  ) => (
    <PipelineInspector
      pipeline={pipeline}
      selection={at}
      onChange={edit}
      onSelect={onNavigate ?? handleSelect}
      onChooseSource={handleChooseSource}
      onChooseOutput={handleChooseOutput}
      onChooseContract={handleChooseContract}
      onAdvanced={() => setView("json")}
      onAdd={handleAddOperation}
      onAddOutput={() => {
        const index = pipelineOutputs(current.current).length;
        handleAddOutput();
        onNavigate?.({ kind: "output", index });
      }}
      catalog={catalog}
      sourceStates={sourceStates}
    />
  );
  const handleRun = () => {
    if (issues.length || isRunning || fileBusy) return;
    setShowResults(true);
    handleSelect({ kind: "review" });
    onRun();
  };
  const recipeItems = [
    ...pipeline.sources.map((source, index) => ({
      id: `source-${index}`,
      label: source.name || `Source ${index + 1}`,
      detail: source.path ? fileName(source.path) : "Choose a file",
      onSelect: () => handleSelect({ kind: "source", index }),
      selected:
        activeSelection.kind === "source" && activeSelection.index === index,
    })),
    ...(pipeline.joins.length
      ? [
          {
            id: "imported",
            label: "Imported configuration",
            detail: "Preserved in Advanced JSON",
            onSelect: () => setView("json"),
            selected: false,
          },
        ]
      : []),
    ...pipeline.transformations.map((step, index) => ({
      id: `step-${index}`,
      label: `${index + 1}. ${operationLabel(step)}`,
      detail: operationDetail(step),
      onSelect: () => handleSelect({ kind: "operation", index }),
      selected:
        activeSelection.kind === "operation" && activeSelection.index === index,
    })),
    ...pipelineOutputs(pipeline).flatMap((output, outputIndex) => [
      ...output.transformations.map((step, index) => ({
        id: `branch-${outputIndex}-${index}`,
        label: `${output.name} · ${operationLabel(step)}`,
        detail: operationDetail(step),
        onSelect: () =>
          handleSelect({ kind: "branch", output: outputIndex, index }),
        selected:
          activeSelection.kind === "branch" &&
          activeSelection.output === outputIndex &&
          activeSelection.index === index,
      })),
      {
        id: `output-${outputIndex}`,
        label: output.name,
        detail: output.path ? fileName(output.path) : "Choose a destination",
        onSelect: () => handleSelect({ kind: "output", index: outputIndex }),
        selected:
          activeSelection.kind === "output" &&
          (activeSelection.index ?? 0) === outputIndex,
      },
    ]),
  ];
  const journey: { id: string; label: string; selection: PipelineSelection }[] =
    [
      {
        id: "connect",
        label: "Connect",
        selection: { kind: "source", index: 0 },
      },
      {
        id: "prepare",
        label: "Prepare",
        selection: pipeline.transformations.length
          ? { kind: "operation", index: 0 }
          : { kind: "prepare" },
      },
      { id: "review", label: "Review", selection: { kind: "review" } },
      { id: "output", label: "Output", selection: { kind: "output" } },
    ];
  return (
    <section className="pipeline-workbench" aria-label="Pipeline editor">
      <header className="pipeline-header">
        <div className="pipeline-identity">
          <label>
            Pipeline name
            <input
              value={pipeline.name}
              onChange={(event) =>
                edit({ ...pipeline, name: event.target.value })
              }
            />
          </label>
          <span className="pipeline-save-state" title={savedFile?.path}>
            {savedFile
              ? hasChanges
                ? "Unsaved changes"
                : "All changes saved"
              : "Unsaved pipeline"}
          </span>
        </div>
        <div className="pipeline-header-actions">
          <button
            className="button secondary small"
            aria-label="Undo"
            disabled={!activeHistory.past.length}
            onClick={() => commit({ type: "undo" })}
          >
            <Undo2 size={15} />
          </button>
          <button
            className="button secondary small"
            aria-label="Redo"
            disabled={!activeHistory.future.length}
            onClick={() => commit({ type: "redo" })}
          >
            <Redo2 size={15} />
          </button>
          <button
            className="button secondary small"
            disabled={fileBusy}
            onClick={handleImport}
          >
            <FolderOpen size={15} />
            Import
          </button>
          <button
            className="button secondary small"
            disabled={fileBusy}
            onClick={handleSave}
          >
            <Save size={15} />
            Save
          </button>
          <button
            className="button primary small"
            disabled={!!issues.length || isRunning || fileBusy}
            aria-describedby="pipeline-status"
            onClick={handleRun}
          >
            <Play size={14} />
            {isRunning ? "Running…" : "Run pipeline"}
          </button>
        </div>
      </header>
      <nav className="pipeline-journey" aria-label="Pipeline workflow">
        {journey.map((step, index) => (
          <div className="pipeline-journey-step" key={step.id}>
            {index > 0 && <ChevronRight size={13} aria-hidden="true" />}
            <button
              aria-current={
                view !== "json" && activeStep === step.id ? "step" : undefined
              }
              onClick={() => {
                handleSelect(step.selection);
                if (step.id === "review") setShowResults(true);
              }}
            >
              <span>{index + 1}</span>
              {step.label}
            </button>
          </div>
        ))}
        <span className="pipeline-journey-hint">Build at your own pace</span>
      </nav>
      <div className="pipeline-body" data-results-open={showResults}>
        <div
          className="pipeline-editor"
          data-tools={showTools && view !== "json"}
          data-inspector={showInspector && view !== "json"}
        >
          {showTools && view !== "json" && (
            <aside className="pipeline-tools" aria-label="Pipeline tools">
              <h2>Build your flow</h2>
              <span className="pipeline-eyebrow">SOURCE</span>
              {!!catalog.filter((entry) => /\.csv$/i.test(entry.path)).length &&
                projectPicker("Loaded project CSV")}
              <button
                className="pipeline-tool"
                disabled={fileBusy}
                onClick={() =>
                  handleChooseSource(
                    activeSelection.kind === "source"
                      ? activeSelection.index
                      : 0,
                  )
                }
              >
                <FilePlus2 size={16} />
                {hasSource ? "Change source" : "Add source"}
              </button>
              {pipeline.sources.length > 1 && (
                <label>
                  Imported sources
                  <select
                    value={
                      activeSelection.kind === "source"
                        ? activeSelection.index
                        : 0
                    }
                    onChange={(event) =>
                      handleSelect({
                        kind: "source",
                        index: Number(event.target.value),
                      })
                    }
                  >
                    {pipeline.sources.map((source, index) => (
                      <option key={index} value={index}>
                        {source.name || `Source ${index + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <span className="pipeline-eyebrow">PREPARE</span>
              <AddPipelineStep
                disabled={!hasSource}
                onAdd={handleAddOperation}
              />
              <button
                className="pipeline-tool"
                onClick={() => handleSelect({ kind: "output" })}
              >
                <HardDrive size={16} />
                Output settings
              </button>
              <button
                className="pipeline-tool"
                onClick={() => handleAddOutput()}
              >
                <Plus size={15} />
                Add output
              </button>
              <button
                className="pipeline-tool pipeline-json-link"
                onClick={() => setView("json")}
              >
                <Braces size={16} />
                Advanced JSON
              </button>
            </aside>
          )}
          <main
            className="pipeline-stage"
            aria-label={
              view === "json" ? "Advanced configuration" : "Pipeline workspace"
            }
          >
            <div className="pipeline-viewbar">
              <div className="pipeline-viewbar-title">
                {view !== "json" && (
                  <button
                    className="pipeline-icon-button"
                    aria-label={showTools ? "Hide tools" : "Show tools"}
                    onClick={() => setShowTools(!showTools)}
                  >
                    {showTools ? (
                      <PanelLeftClose size={16} />
                    ) : (
                      <PanelLeftOpen size={16} />
                    )}
                  </button>
                )}
                <span>
                  {view === "json"
                    ? "Advanced configuration"
                    : view === "recipe"
                      ? "Your recipe"
                      : "Pipeline canvas"}
                </span>
              </div>
              <div className="pipeline-view-actions">
                <div
                  className="pipeline-view-switch"
                  role="group"
                  aria-label="Editor view"
                >
                  <button
                    aria-pressed={view === "canvas"}
                    onClick={() => setView("canvas")}
                  >
                    <Workflow size={14} />
                    Canvas
                  </button>
                  <button
                    aria-pressed={view === "recipe"}
                    onClick={() => setView("recipe")}
                  >
                    <LayoutList size={14} />
                    Recipe
                  </button>
                </div>
                {view !== "json" && (
                  <button
                    className="pipeline-icon-button"
                    aria-label={
                      showInspector ? "Hide settings" : "Show settings"
                    }
                    onClick={() => setShowInspector(!showInspector)}
                  >
                    {showInspector ? (
                      <PanelRightClose size={16} />
                    ) : (
                      <PanelRightOpen size={16} />
                    )}
                  </button>
                )}
                {!showTools && view !== "json" && (
                  <button
                    className="pipeline-icon-button"
                    aria-label="Advanced JSON"
                    onClick={() => setView("json")}
                  >
                    <Braces size={15} />
                  </button>
                )}
              </div>
            </div>
            <div className="pipeline-json" hidden={view !== "json"}>
              <JsonEditor
                value={pipeline}
                onApply={edit}
                validate={isPipeline}
                label="Complete pipeline JSON"
              />
            </div>
            {view !== "json" && !hasSource && (
              <div className="pipeline-empty">
                <span className="pipeline-empty-icon">
                  <Workflow size={27} />
                </span>
                <h2>Start with your data</h2>
                <p>
                  Connect a source, prepare your rows,
                  <br />
                  and choose where to save the result.
                </p>
                <button
                  className="button primary"
                  disabled={fileBusy}
                  onClick={() => handleChooseSource()}
                >
                  <Plus size={16} />
                  Add first source
                </button>
                <small>Local files · Your source stays unchanged</small>
                {!!catalog.filter((entry) => /\.csv$/i.test(entry.path))
                  .length && projectPicker("Start from project CSV")}
              </div>
            )}
            {hasSource && (
              <div className="pipeline-canvas" hidden={view !== "canvas"}>
                <PipelineCanvas
                  pipeline={pipeline}
                  selection={activeSelection}
                  onSelect={handleSelect}
                  onAdvanced={() => setView("json")}
                  onChange={edit}
                  onAdd={handleGraphAdd}
                  onAddOutput={handleAddOutput}
                  onRemove={handleGraphRemove}
                  renderEditor={inspector}
                  onEdit={(at) => {
                    setSelection(at);
                    setShowInspector(false);
                    setShowResults(false);
                  }}
                />
              </div>
            )}
            {hasSource && view === "recipe" && (
              <div className="pipeline-recipe" ref={recipeRef}>
                <PageItems
                  items={recipeItems}
                  label="Recipe steps"
                  size={recipeCapacity}
                  render={(item) => (
                    <button
                      key={item.id}
                      className="pipeline-recipe-step"
                      aria-pressed={item.selected}
                      onClick={item.onSelect}
                    >
                      <span>
                        <strong>{item.label}</strong>
                        <small>{item.detail}</small>
                      </span>
                      <ChevronRight size={15} />
                    </button>
                  )}
                />
              </div>
            )}
            {hasSource && view !== "json" && (
              <div className="pipeline-canvas-hint">
                Edit nodes directly on the map
                {view === "canvas"
                  ? " · Drag its grip to arrange"
                  : " · Execution follows step order"}
              </div>
            )}
          </main>
          {showInspector && view !== "json" && inspector(activeSelection)}
        </div>
        <section className="pipeline-results" aria-label="Last run output">
          <div className="pipeline-results-heading">
            <button
              aria-expanded={showResults}
              aria-controls="pipeline-results-content"
              onClick={() => setShowResults(!showResults)}
            >
              {showResults ? (
                <ChevronDown size={15} />
              ) : (
                <ChevronRight size={15} />
              )}
              Last run output
            </button>
            <span>
              {showResults
                ? "Current edits apply on the next run"
                : "Preview · Profile · Quality gate"}
            </span>
          </div>
          <div
            id="pipeline-results-content"
            className="pipeline-results-content"
            hidden={!showResults}
          >
            {results}
          </div>
        </section>
      </div>
      <footer className="pipeline-footer">
        <span id="pipeline-status" role="status">
          {fileBusy
            ? "Working with local files…"
            : isRunning
              ? activeJob?.message || "Preparing pipeline execution…"
              : job?.status === "failed"
                ? job.error?.message ||
                  job.message ||
                  "The last run failed. Review execution details."
                : job?.status === "cancelled"
                  ? "The last run was cancelled."
                  : issues[0]?.message ||
                    "Ready to run · Source and destination configured"}
        </span>
        {activeJob && onCancel && (
          <button
            className="pipeline-text-button"
            onClick={() => onCancel(activeJob.jobId)}
          >
            Cancel run
          </button>
        )}
        {!isRunning && !!issues.length && (
          <button
            className="pipeline-text-button"
            onClick={() => handleSelect({ kind: "review" })}
          >
            Review setup
          </button>
        )}
      </footer>
    </section>
  );
}
