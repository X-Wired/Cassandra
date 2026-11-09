import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Braces,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  FolderOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelBottomClose,
  PanelBottomOpen,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Save,
  Trash2,
  Undo2,
} from "lucide-react";
import { chooseFile, native, saveFile } from "../../shared/native/commands";
import { errorMessage, isContract } from "../../shared/native/decode";
import {
  defaultReadOptions,
  type Contract,
  type JobUpdate,
  type SourceReadOptions,
} from "../../shared/native/types";
import { JsonEditor } from "../../shared/ui/JsonEditor";
import { Pager } from "../../shared/ui/Pager";
import { SchemaChanges } from "../../shared/ui/SchemaChanges";
import { useTableCapacity } from "../../shared/ui/useTableCapacity";
import { QualityPreview, QualityEvidence } from "./QualityPreview";
import { QualityResults } from "./QualityResults";
import { QualityRuleForm } from "./QualityRuleForm";
import { QualitySchema } from "./QualitySchema";
import {
  contractIssues,
  defaultQualityRule,
  qualityFileName,
  qualitySignature,
  resultForRule,
  ruleDescription,
  ruleLabel,
  ruleTypes,
  type QualityColumn,
  type QualityRun,
  type QualityValidationInput,
} from "./qualityModel";
import { useQualitySource } from "./useQualitySource";
import { useQualityContracts } from "./useQualityContracts";
import "./quality.css";

export { QualityResults } from "./QualityResults";
type View = "checks" | "schema" | "report" | "json";

export function QualityPage({
  contract,
  onChange,
  path,
  onPath,
  dataPath,
  onChooseData,
  datasetPicker,
  onRun,
  lastRun,
  onError,
  readOptions = defaultReadOptions(),
  rowLimit = null,
  job,
  busy = false,
  onCancel,
  contractRoot = "",
}: {
  contract: Contract;
  onChange: (value: Contract) => void;
  path: string;
  onPath: (value: string) => void;
  dataPath: string;
  onChooseData: () => void;
  datasetPicker: ReactNode;
  onRun: (input: QualityValidationInput) => void;
  lastRun: QualityRun | null;
  onError: (error: unknown) => void;
  readOptions?: SourceReadOptions;
  rowLimit?: number | null;
  job?: JobUpdate;
  busy?: boolean;
  onCancel?: (id: string) => void;
  contractRoot?: string;
}) {
  const availableContracts = useQualityContracts(contractRoot);
  const [strict, setStrict] = useState(true),
    [column, setColumn] = useState<QualityColumn>({ kind: "all" });
  const [view, setView] = useState<View>("checks"),
    [detail, setDetail] = useState<"settings" | "evidence">("settings");
  const [selectedRule, setSelectedRule] = useState<number | null>(null),
    [newType, setNewType] = useState("not_null");
  const [showColumns, setShowColumns] = useState(true),
    [showPreview, setShowPreview] = useState(true),
    [showInspector, setShowInspector] = useState(true);
  const [failedOnly, setFailedOnly] = useState(false),
    [ruleOffset, setRuleOffset] = useState(0),
    [columnOffset, setColumnOffset] = useState(0);
  const [fileBusy, setFileBusy] = useState(false),
    [fileError, setFileError] = useState("");
  const [saved, setSaved] = useState<{ path: string; value: string } | null>(
    null,
  );
  const [history, setHistory] = useState<{
    present: Contract;
    past: Contract[];
    future: Contract[];
  }>({ present: contract, past: [], future: [] });
  const historyRef = useRef(history),
    mounted = useRef(true),
    filePending = useRef(false);
  historyRef.current =
    history.present === contract
      ? history
      : { present: contract, past: [], future: [] };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const input: QualityValidationInput = {
    dataPath,
    path,
    contract,
    strict,
    readOptions,
    rowLimit,
  };
  const current = useRef(input);
  current.current = input;
  const source = useQualitySource(dataPath, readOptions);
  const observed =
    source.state?.status === "ready" ? source.state.source.columns : [];
  const columnNames = [
    ...new Set([
      ...observed.map(([name]) => name),
      ...Object.keys(contract.schema),
      ...contract.rules.flatMap((rule) =>
        "column" in rule && rule.column ? [rule.column] : [],
      ),
    ]),
  ];
  const selectedColumn = column.kind === "column" ? column.name : null;
  const { ref: rulesRef, capacity: ruleCapacity } = useTableCapacity(
    view,
    46,
    0,
  );
  const { ref: columnsRef, capacity: columnCapacity } = useTableCapacity(
    "quality-columns",
    37,
    0,
  );
  const activeJob =
    job?.status === "running" || job?.status === "queued" ? job : undefined;
  const isRunning = busy || !!activeJob;
  const issues = contractIssues(contract);
  const isSaved =
    saved?.path === path && saved.value === JSON.stringify(contract);
  const isReportCurrent =
    !!lastRun &&
    lastRun.contextKnown !== false &&
    lastRun.path === path &&
    qualitySignature(input) === qualitySignature(lastRun);
  const sourceMatches =
    lastRun?.dataPath === dataPath &&
    JSON.stringify(lastRun.readOptions) === JSON.stringify(readOptions);
  const resultAt = (index: number) =>
    sourceMatches ? resultForRule(contract, index, lastRun) : undefined;
  const visibleRules = contract.rules
    .map((rule, index) => ({ rule, index, result: resultAt(index) }))
    .filter(
      ({ rule, result }) =>
        (column.kind === "all" ||
          (column.kind === "dataset"
            ? rule.type === "row_count"
            : "column" in rule && rule.column === column.name)) &&
        (!failedOnly || result?.passed === false),
    );
  const selected =
    visibleRules.find((item) => item.index === selectedRule) ?? visibleRules[0];
  const ruleStart =
    Math.min(
      Math.floor(ruleOffset / ruleCapacity),
      Math.max(0, Math.ceil(visibleRules.length / ruleCapacity) - 1),
    ) * ruleCapacity;
  const columnStart =
    Math.min(
      Math.floor(columnOffset / columnCapacity),
      Math.max(0, Math.ceil(columnNames.length / columnCapacity) - 1),
    ) * columnCapacity;
  const isFullView = view === "json" || view === "report";
  const edit = (next: Contract) => {
    const previous = historyRef.current;
    const nextHistory = {
      present: next,
      past: [...previous.past, previous.present].slice(-100),
      future: [],
    };
    historyRef.current = nextHistory;
    setHistory(nextHistory);
    onChange(next);
  };
  const travel = (redo: boolean) => {
    const current = historyRef.current,
      stack = redo ? current.future : current.past;
    if (!stack.length) return;
    const next = redo
      ? {
          present: stack[0],
          past: [...current.past, current.present],
          future: stack.slice(1),
        }
      : {
          present: stack[stack.length - 1],
          past: stack.slice(0, -1),
          future: [current.present, ...current.future],
        };
    historyRef.current = next;
    setHistory(next);
    onChange(next.present);
  };
  const perform = async (action: () => Promise<void>) => {
    if (filePending.current) return;
    filePending.current = true;
    setFileBusy(true);
    setFileError("");
    try {
      await action();
    } catch (error) {
      if (mounted.current) {
        setFileError(errorMessage(error));
        onError(error);
      }
    } finally {
      filePending.current = false;
      if (mounted.current) setFileBusy(false);
    }
  };
  const persistContract = async (
    snapshot: Contract,
  ): Promise<string | null> => {
    const selected =
      current.current.path ||
      (await saveFile("Save contract", "contract.yaml", [
        "yaml",
        "yml",
        "json",
      ]));
    if (!selected || !mounted.current) return null;
    await native.writeContract(selected, snapshot);
    if (!mounted.current) return null;
    setSaved({ path: selected, value: JSON.stringify(snapshot) });
    onPath(selected);
    return selected;
  };
  const handleSave = () =>
    void perform(async () => {
      await persistContract(structuredClone(current.current.contract));
    });
  const handleImport = (catalogPath?: string) =>
    void perform(async () => {
      const selected =
        catalogPath ??
        (await chooseFile("Import contract", ["yaml", "yml", "json"]));
      if (!selected || !mounted.current) return;
      const imported = await native.readContract(selected);
      if (!mounted.current) return;
      edit(imported);
      onPath(selected);
      setSaved({ path: selected, value: JSON.stringify(imported) });
      setColumn({ kind: "all" });
      setSelectedRule(null);
      setDetail("settings");
    });
  const handleValidate = () => {
    if (!dataPath || issues.length || isRunning || filePending.current) return;
    void perform(async () => {
      const snapshot = structuredClone(current.current);
      const selected = await persistContract(snapshot.contract);
      if (!selected || !mounted.current) return;
      if (qualitySignature(snapshot) !== qualitySignature(current.current))
        throw new Error(
          "The dataset or checks changed while saving. Validate again to use the latest settings.",
        );
      onRun({ ...snapshot, path: selected });
      setDetail("evidence");
      setView("checks");
    });
  };
  const handleColumn = (next: QualityColumn) => {
    setColumn(next);
    setRuleOffset(0);
    setSelectedRule(null);
    if (isFullView) setView("checks");
  };
  const handleAdd = () => {
    const name = selectedColumn || observed[0]?.[0] || "";
    const nextRule = defaultQualityRule(newType, name);
    const nextColumn: QualityColumn =
      newType === "row_count"
        ? { kind: "dataset" }
        : column.kind === "dataset"
          ? { kind: "column", name }
          : column;
    const next = { ...contract, rules: [...contract.rules, nextRule] };
    const matching = next.rules.filter(
      (rule) =>
        nextColumn.kind === "all" ||
        (nextColumn.kind === "dataset"
          ? rule.type === "row_count"
          : "column" in rule && rule.column === nextColumn.name),
    );
    edit(next);
    setColumn(nextColumn);
    setSelectedRule(contract.rules.length);
    setFailedOnly(false);
    setRuleOffset(
      Math.floor((matching.length - 1) / ruleCapacity) * ruleCapacity,
    );
    setDetail("settings");
    setShowInspector(true);
    setView("checks");
  };
  return (
    <section className="quality-workbench" aria-label="Data quality workspace">
      <header className="quality-header">
        <div className="quality-identity">
          <h2>Quality contract</h2>
          <span title={path}>
            {path ? qualityFileName(path) : "New contract"} ·{" "}
            {isSaved ? "Saved" : "Unsaved changes"}
          </span>
        </div>
        <div className="quality-header-actions">
          <button
            className="button secondary small"
            aria-label="Undo contract change"
            disabled={!historyRef.current.past.length}
            onClick={() => travel(false)}
          >
            <Undo2 size={14} />
          </button>
          <button
            className="button secondary small"
            aria-label="Redo contract change"
            disabled={!historyRef.current.future.length}
            onClick={() => travel(true)}
          >
            <Redo2 size={14} />
          </button>
          <button
            className="button secondary small"
            disabled={fileBusy || isRunning}
            onClick={() => handleImport()}
          >
            <FolderOpen size={14} />
            Import
          </button>
          <button
            className="button secondary small"
            disabled={fileBusy}
            onClick={handleSave}
          >
            <Save size={14} />
            Save
          </button>
          <button
            className="button primary small"
            disabled={fileBusy || isRunning || !dataPath || !!issues.length}
            aria-describedby="quality-status"
            onClick={handleValidate}
          >
            <Play size={14} />
            {fileBusy
              ? "Saving…"
              : isRunning
                ? "Validating…"
                : "Save & validate"}
          </button>
        </div>
      </header>
      <div className="quality-summary">
        <div>
          {lastRun ? (
            <>
              <div className="quality-summary-counts">
                <strong
                  data-outcome={
                    lastRun.report.failed_rules ? "failed" : "passed"
                  }
                >
                  {lastRun.report.failed_rules} failed
                </strong>
                <span>{lastRun.report.passed_rules} passed</span>
                <span>
                  {lastRun.report.schema_drift
                    ? lastRun.report.schema_drift.is_drifted
                      ? "Schema changed"
                      : "Schema matches"
                    : "Schema not checked"}
                </span>
                {lastRun.report.total_rules === 0 && (
                  <span>No row checks evaluated</span>
                )}
              </div>
              <small
                title={`${lastRun.dataPath} · ${lastRun.path} · ${lastRun.runId}`}
              >
                {qualityFileName(lastRun.dataPath)} ·{" "}
                {qualityFileName(lastRun.path)} ·{" "}
                {lastRun.rowLimit == null
                  ? "Full dataset"
                  : `Up to ${lastRun.rowLimit.toLocaleString()} rows`}{" "}
                ·{" "}
                {isReportCurrent
                  ? "Current settings"
                  : "Previous dataset or settings"}
              </small>
            </>
          ) : (
            <>
              <strong>Define what valid data means</strong>
              <small>
                Choose a dataset, add checks or an expected schema, then
                validate.
              </small>
            </>
          )}
        </div>
        <button
          className="quality-text-button"
          disabled={!lastRun}
          onClick={() => setView(view === "report" ? "checks" : "report")}
        >
          {view === "report" ? "Back to checks" : "Last report"}
          <ChevronRight size={13} />
        </button>
      </div>
      <div className="quality-columns-layout" data-columns={showColumns}>
        {showColumns && (
          <aside className="quality-source" aria-label="Dataset and columns">
            <h3>Dataset</h3>
            {datasetPicker}
            {contractRoot && (
              <div className="quality-contract-catalog">
                <label>
                  Catalog contract
                  <select
                    aria-label="Catalog contract"
                    value={path}
                    disabled={
                      fileBusy || isRunning || availableContracts.loading
                    }
                    onChange={(event) => {
                      if (event.target.value) handleImport(event.target.value);
                    }}
                  >
                    <option value="">
                      {availableContracts.loading
                        ? "Finding YAML contracts…"
                        : "Choose a YAML contract"}
                    </option>
                    {path && !availableContracts.paths.includes(path) && (
                      <option value={path}>{qualityFileName(path)}</option>
                    )}
                    {availableContracts.paths.map((file) => (
                      <option key={file} value={file}>
                        {qualityFileName(file)}
                      </option>
                    ))}
                  </select>
                </label>
                <div>
                  <small title={contractRoot}>
                    {availableContracts.paths.length} YAML contracts ·
                    project/source folder
                  </small>
                  <button
                    className="quality-text-button"
                    aria-label="Refresh quality contracts"
                    disabled={availableContracts.loading}
                    onClick={availableContracts.refresh}
                  >
                    <RefreshCw size={12} />
                  </button>
                </div>
                {availableContracts.error && (
                  <small role="alert">{availableContracts.error}</small>
                )}
              </div>
            )}
            <button className="button secondary small" onClick={onChooseData}>
              <FileSpreadsheet size={14} />
              {dataPath ? "Change dataset" : "Choose dataset"}
            </button>
            <small className="quality-source-path" title={dataPath}>
              {dataPath || "Local files stay on this device"}
            </small>
            <div className="quality-source-links">
              <button
                aria-pressed={column.kind === "all"}
                onClick={() => handleColumn({ kind: "all" })}
              >
                All columns
              </button>
              <button
                aria-pressed={column.kind === "dataset"}
                onClick={() => handleColumn({ kind: "dataset" })}
              >
                Dataset checks
              </button>
            </div>
            <div className="quality-column-list" ref={columnsRef}>
              {columnNames
                .slice(columnStart, columnStart + columnCapacity)
                .map((name) => (
                  <button
                    key={name}
                    aria-label={`${name} ${observed.find(([key]) => key === name)?.[1] ?? "Contract"}`}
                    aria-pressed={selectedColumn === name}
                    onClick={() => handleColumn({ kind: "column", name })}
                  >
                    <span>{name}</span>
                    <small>
                      {observed.find(([key]) => key === name)?.[1] ??
                        "Contract"}
                    </small>
                  </button>
                ))}
              {!columnNames.length && (
                <p>
                  {source.state?.status === "loading" ||
                  (dataPath && !source.state)
                    ? "Inspecting columns…"
                    : "Columns appear after choosing a dataset."}
                </p>
              )}
            </div>
            <Pager
              label="Columns"
              offset={columnStart}
              size={columnCapacity}
              total={columnNames.length}
              onPage={setColumnOffset}
            />
            <div className="quality-policy">
              <label>
                On violations
                <select
                  value={strict ? "strict" : "report"}
                  onChange={(event) =>
                    setStrict(event.target.value === "strict")
                  }
                >
                  <option value="strict">Fail validation</option>
                  <option value="report">Report findings</option>
                </select>
              </label>
              <small>
                Both modes retain findings. Source data stays unchanged.
              </small>
            </div>
          </aside>
        )}
        <div
          className="quality-main"
          data-full={isFullView}
          data-preview={showPreview && !isFullView}
          data-inspector={showInspector && !isFullView}
        >
          <div className="quality-viewbar">
            <div className="quality-view-title">
              <button
                className="quality-icon-button"
                aria-label={showColumns ? "Hide columns" : "Show columns"}
                onClick={() => setShowColumns(!showColumns)}
              >
                {showColumns ? (
                  <PanelLeftClose size={16} />
                ) : (
                  <PanelLeftOpen size={16} />
                )}
              </button>
              <span>
                {selectedColumn ||
                  (column.kind === "dataset"
                    ? "Dataset checks"
                    : "All columns")}
              </span>
            </div>
            <div className="quality-view-actions">
              <div
                className="quality-views"
                role="group"
                aria-label="Quality view"
              >
                <button
                  aria-pressed={view === "checks"}
                  onClick={() => setView("checks")}
                >
                  Checks
                </button>
                <button
                  aria-pressed={view === "schema"}
                  onClick={() => setView("schema")}
                >
                  Expected schema
                </button>
              </div>
              <button
                className="quality-icon-button"
                aria-label="Advanced contract JSON"
                onClick={() => setView("json")}
              >
                <Braces size={16} />
              </button>
              {!isFullView && (
                <button
                  className="quality-icon-button"
                  aria-label={
                    showInspector ? "Hide check details" : "Show check details"
                  }
                  onClick={() => setShowInspector(!showInspector)}
                >
                  {showInspector ? (
                    <PanelBottomClose size={16} />
                  ) : (
                    <PanelBottomOpen size={16} />
                  )}
                </button>
              )}
            </div>
          </div>
          {!isFullView && showPreview && (
            <section className="quality-preview" aria-label="Dataset preview">
              <header>
                <h3>Source preview</h3>
                <span>
                  First{" "}
                  {source.state?.status === "ready"
                    ? source.state.source.preview.rows.length.toLocaleString()
                    : "up to 100"}{" "}
                  rows · Not a full-data count
                </span>
                <button
                  className="quality-icon-button"
                  aria-label="Collapse source preview"
                  onClick={() => setShowPreview(false)}
                >
                  <ChevronDown size={14} />
                </button>
              </header>
              {source.state?.status === "ready" ? (
                <QualityPreview
                  key={`${dataPath}-${JSON.stringify(readOptions)}`}
                  preview={source.state.source.preview}
                  selectedColumn={selectedColumn}
                  onColumn={(name) => handleColumn({ kind: "column", name })}
                />
              ) : (
                <div className="quality-preview-empty">
                  {!dataPath ? (
                    <>
                      <p>Start with a local dataset</p>
                      <button
                        className="button primary small"
                        onClick={onChooseData}
                      >
                        Choose dataset
                      </button>
                    </>
                  ) : source.state?.status === "error" ? (
                    <>
                      <p role="alert">{source.state.message}</p>
                      <button
                        className="button secondary small"
                        onClick={source.retry}
                      >
                        Retry preview
                      </button>
                    </>
                  ) : (
                    <p role="status">Inspecting the source preview…</p>
                  )}
                </div>
              )}
            </section>
          )}
          {!isFullView && !showPreview && (
            <button
              className="quality-preview-restore quality-text-button"
              onClick={() => setShowPreview(true)}
            >
              Show source preview
              <ChevronRight size={13} />
            </button>
          )}
          <section
            className="quality-content"
            aria-label={
              view === "checks"
                ? "Column checks"
                : view === "schema"
                  ? "Expected schema editor"
                  : view === "report"
                    ? "Retained validation report"
                    : "Advanced contract"
            }
          >
            {view === "checks" && (
              <>
                <div className="quality-check-toolbar">
                  <h3>
                    {selectedColumn
                      ? `${selectedColumn} checks`
                      : column.kind === "dataset"
                        ? "Dataset checks"
                        : "All checks"}{" "}
                    · {visibleRules.length}
                  </h3>
                  <div
                    className="quality-views"
                    role="group"
                    aria-label="Outcome filter"
                  >
                    <button
                      aria-pressed={!failedOnly}
                      onClick={() => {
                        setFailedOnly(false);
                        setRuleOffset(0);
                      }}
                    >
                      All
                    </button>
                    <button
                      aria-pressed={failedOnly}
                      onClick={() => {
                        setFailedOnly(true);
                        setRuleOffset(0);
                      }}
                    >
                      Failed
                    </button>
                  </div>
                </div>
                <div className="quality-rule-list" ref={rulesRef}>
                  {visibleRules
                    .slice(ruleStart, ruleStart + ruleCapacity)
                    .map(({ rule, index, result }) => (
                      <button
                        className="quality-rule-row"
                        aria-label={`${ruleLabel(rule.type)} ${"column" in rule ? rule.column : "Dataset"} ${!result ? "Not evaluated" : result.passed ? "Passed" : `${result.violation_count.toLocaleString()} violations`}`}
                        key={index}
                        aria-pressed={selected?.index === index}
                        onClick={() => {
                          setSelectedRule(index);
                          setShowInspector(true);
                          setDetail(result ? "evidence" : "settings");
                        }}
                      >
                        <span>
                          <strong>{ruleLabel(rule.type)}</strong>
                          <small>
                            {"column" in rule
                              ? rule.column || "Choose a column"
                              : "Dataset"}
                          </small>
                        </span>
                        <span
                          className="quality-rule-outcome"
                          data-outcome={
                            !result
                              ? "pending"
                              : result.passed
                                ? "passed"
                                : "failed"
                          }
                        >
                          {!result
                            ? "Not evaluated"
                            : result.passed
                              ? "Passed"
                              : `${result.violation_count.toLocaleString()} violations`}
                        </span>
                      </button>
                    ))}
                  {!visibleRules.length && (
                    <div className="quality-empty-detail">
                      <p>
                        {failedOnly
                          ? "No matching failed checks in the last report."
                          : "No checks in this view."}
                      </p>
                      <small>
                        {failedOnly
                          ? "Changes need another validation. You can also open the complete previous report."
                          : "Add a check below or define an expected schema."}
                      </small>
                    </div>
                  )}
                </div>
                <Pager
                  label="Checks"
                  offset={ruleStart}
                  size={ruleCapacity}
                  total={visibleRules.length}
                  onPage={setRuleOffset}
                />
                <div className="quality-add-check">
                  <label>
                    New check
                    <select
                      value={newType}
                      onChange={(event) => setNewType(event.target.value)}
                    >
                      {ruleTypes.map(({ type, label }) => (
                        <option value={type} key={type}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="button secondary small"
                    onClick={handleAdd}
                  >
                    <Plus size={14} />
                    Add check
                  </button>
                </div>
              </>
            )}
            {view === "schema" && (
              <QualitySchema
                contract={contract}
                observed={observed}
                selectedColumn={selectedColumn}
                onChange={edit}
              />
            )}
            {view === "report" &&
              (lastRun ? (
                <>
                  <small className="quality-report-provenance">
                    Dataset: {lastRun.dataPath} · Contract: {lastRun.path} ·
                    Run: {lastRun.runId}
                  </small>
                  <QualityResults key={lastRun.runId} report={lastRun.report} />
                </>
              ) : (
                <p>No retained validation report.</p>
              ))}
            <div className="quality-json" hidden={view !== "json"}>
              <JsonEditor
                value={contract}
                validate={isContract}
                onApply={edit}
                label="Complete contract JSON"
              />
            </div>
          </section>
          {showInspector && !isFullView && (
            <section className="quality-inspector" aria-label="Selected check">
              <header>
                <h3>
                  {view === "schema"
                    ? "Last schema comparison"
                    : selected
                      ? ruleLabel(selected.rule.type)
                      : "Check details"}
                </h3>
                {view === "checks" && (
                  <>
                    <div
                      className="quality-views"
                      role="group"
                      aria-label="Check details"
                    >
                      <button
                        aria-pressed={detail === "evidence"}
                        onClick={() => setDetail("evidence")}
                      >
                        Evidence
                      </button>
                      <button
                        aria-pressed={detail === "settings"}
                        onClick={() => setDetail("settings")}
                      >
                        Settings
                      </button>
                    </div>
                    {selected && (
                      <button
                        className="quality-icon-button quality-remove"
                        aria-label="Remove selected check"
                        onClick={() => {
                          edit({
                            ...contract,
                            rules: contract.rules.filter(
                              (_, index) => index !== selected.index,
                            ),
                          });
                          setSelectedRule(null);
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </>
                )}
              </header>
              <div className="quality-inspector-body">
                {view === "schema" ? (
                  <>
                    {lastRun ? (
                      <SchemaChanges drift={lastRun.report.schema_drift} />
                    ) : (
                      <p>
                        Validate to compare the expected schema with the
                        dataset.
                      </p>
                    )}
                    <small>
                      Editing expected types changes the contract, not the
                      source data.
                      {!isReportCurrent && lastRun
                        ? " This comparison belongs to the previous dataset or settings."
                        : ""}
                    </small>
                  </>
                ) : selected ? (
                  detail === "settings" ? (
                    <>
                      <p className="quality-rule-description">
                        {ruleDescription(selected.rule)}
                      </p>
                      <QualityRuleForm
                        key={`${selected.index}-${selected.rule.type}`}
                        rule={selected.rule}
                        columns={columnNames}
                        onChange={(rule) =>
                          edit({
                            ...contract,
                            rules: contract.rules.map((current, index) =>
                              index === selected.index ? rule : current,
                            ),
                          })
                        }
                      />
                    </>
                  ) : (
                    <>
                      <QualityEvidence
                        key={`${lastRun?.runId}-${selected.index}`}
                        result={selected.result}
                        headers={lastRun?.report.example_columns ?? []}
                      />
                      {lastRun && !isReportCurrent && (
                        <small>
                          Retained evidence: previous dataset or settings.
                          Validate again to refresh.
                        </small>
                      )}
                    </>
                  )
                ) : (
                  <p>
                    Select a check to edit its settings or inspect its evidence.
                  </p>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
      <footer className="quality-footer">
        <span id="quality-status" role={fileError ? "alert" : "status"}>
          {fileError ||
            (fileBusy
              ? "Saving contract…"
              : isRunning
                ? activeJob?.message || "Preparing validation…"
                : job?.status === "failed"
                  ? job.error?.message ||
                    job.message ||
                    "Validation failed. The last report remains available."
                  : job?.status === "cancelled"
                    ? "Validation cancelled. The last report remains available."
                    : !dataPath
                      ? "Choose a dataset to begin."
                      : issues[0] ||
                        (lastRun && !isReportCurrent
                          ? "Settings changed · Last report retained"
                          : "Ready to validate · Counts describe evaluated data"))}
        </span>
        {activeJob && onCancel && (
          <button
            className="quality-text-button"
            onClick={() => onCancel(activeJob.jobId)}
          >
            Cancel validation
          </button>
        )}
      </footer>
    </section>
  );
}
