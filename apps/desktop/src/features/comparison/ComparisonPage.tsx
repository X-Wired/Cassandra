import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Play, Square } from "lucide-react";
import {
  defaultReadOptions,
  type CatalogEntry,
  type ComparisonInput,
  type ComparisonReport,
  type JobUpdate,
  type ProjectManifest,
} from "../../shared/native/types";
import { errorMessage } from "../../shared/native/decode";
import { ComparisonSource } from "./ComparisonSource";
import { ComparisonSummary } from "./ComparisonSummary";
import { ComparisonColumns, ComparisonSchema } from "./ComparisonColumns";
import { ComparisonEvidence } from "./ComparisonEvidence";
import { columnChange, inputKey } from "./comparisonModel";
import "./comparison.css";

export function ComparisonPage({
  catalog,
  project,
  projectPath,
  report,
  sourceStates,
  busy,
  job,
  error,
  onRun,
  onCancel,
  onChooseFile,
}: {
  catalog: CatalogEntry[];
  project: ProjectManifest | null;
  projectPath: string;
  report: ComparisonReport | null;
  sourceStates: Record<string, string>;
  busy: boolean;
  job: JobUpdate | undefined;
  error: string | null;
  onRun: (left: ComparisonInput, right: ComparisonInput) => void;
  onCancel: (id: string) => void;
  onChooseFile: (side: string) => Promise<string | null>;
}) {
  const [left, setLeft] = useState<ComparisonInput | null>(
    report?.left_source ?? null,
  );
  const [right, setRight] = useState<ComparisonInput | null>(
    report?.right_source ?? null,
  );
  const [selected, setSelected] = useState("");
  const [choosing, setChoosing] = useState<"Reference" | "Current" | null>(
    null,
  );
  const [dialogError, setDialogError] = useState<string | null>(null);
  const dialogPending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const unavailable = [left, right].some(
    (input) =>
      input?.kind === "source" &&
      catalog.some(
        (entry) =>
          entry.path === input.path &&
          ["changed", "missing"].includes(sourceStates[entry.id]),
      ),
  );
  const locked = busy || choosing !== null;
  const activeJob =
    busy && job && ["running", "queued"].includes(job.status) ? job : null;
  const outdated =
    !!report &&
    (inputKey(left) !== inputKey(report.left_source) ||
      inputKey(right) !== inputKey(report.right_source));
  const same = left && right && inputKey(left) === inputKey(right);
  const column =
    report?.columns.find((value) => value.name === selected) ??
    report?.columns.find(
      (value) => columnChange(value) !== "No observed change",
    ) ??
    report?.columns[0];
  const choose = async (side: "Reference" | "Current") => {
    if (dialogPending.current || busy) return;
    dialogPending.current = true;
    setChoosing(side);
    setDialogError(null);
    try {
      const path = await onChooseFile(side.toLowerCase());
      if (path && mounted.current) {
        const input: ComparisonInput = {
          kind: "source",
          path,
          read_options: defaultReadOptions(),
        };
        if (side === "Reference") setLeft(input);
        else setRight(input);
      }
    } catch (failure) {
      if (mounted.current) setDialogError(errorMessage(failure));
    } finally {
      dialogPending.current = false;
      if (mounted.current) setChoosing(null);
    }
  };
  return (
    <section className="comparison-workbench" aria-label="Compare workspace">
      <header className="comparison-header">
        <div>
          <h1>Understand what changed</h1>
          <p>
            Connect two versions, find the differences, inspect the evidence.
          </p>
        </div>
        <div>
          {activeJob && (
            <button
              className="button secondary small"
              onClick={() => onCancel(activeJob.jobId)}
            >
              <Square size={12} />
              Cancel comparison
            </button>
          )}
          <button
            className="button primary small"
            disabled={!left || !right || locked || unavailable}
            onClick={() => {
              if (left && right && !locked && !unavailable) onRun(left, right);
            }}
          >
            <Play size={14} />
            {busy ? "Comparing…" : report ? "Compare again" : "Run comparison"}
          </button>
        </div>
      </header>
      <section className="comparison-sources" aria-label="Comparison sources">
        <div className="comparison-source-caption">
          <span className="comparison-eyebrow">01 · Connect two versions</span>
          <span>
            Live files use full data · Saved profiles keep recorded coverage
          </span>
        </div>
        <div className="comparison-source-pair">
          <ComparisonSource
            side="Reference"
            value={left}
            catalog={catalog}
            project={project}
            projectPath={projectPath}
            sourceStates={sourceStates}
            disabled={locked}
            choosing={choosing === "Reference"}
            onChange={setLeft}
            onChoose={() => void choose("Reference")}
          />
          <button
            className="comparison-swap"
            title="Swap reference and current"
            aria-label="Swap reference and current"
            disabled={locked || (!left && !right)}
            onClick={() => {
              setLeft(right);
              setRight(left);
            }}
          >
            <ArrowLeftRight size={16} />
          </button>
          <ComparisonSource
            side="Current"
            value={right}
            catalog={catalog}
            project={project}
            projectPath={projectPath}
            sourceStates={sourceStates}
            disabled={locked}
            choosing={choosing === "Current"}
            onChange={setRight}
            onChoose={() => void choose("Current")}
          />
        </div>
        {(dialogError || unavailable || same) && (
          <p
            className="comparison-source-notice"
            role={dialogError || unavailable ? "alert" : "status"}
          >
            {dialogError ??
              (unavailable
                ? "Refresh or locate changed or missing catalog sources in Overview before comparing."
                : "Both sides use the same source and read settings.")}
          </p>
        )}
      </section>
      <ComparisonSummary
        report={report}
        ready={!!left && !!right}
        status={
          busy
            ? "updating"
            : error
              ? "failed"
              : job?.status === "cancelled"
                ? "cancelled"
                : outdated
                  ? "outdated"
                  : "current"
        }
      />
      <div className="comparison-analysis">
        <div className="comparison-findings">
          <ComparisonColumns
            report={report}
            selected={column?.name ?? ""}
            onSelect={setSelected}
          />
          <ComparisonSchema report={report} onSelect={setSelected} />
        </div>
        <ComparisonEvidence
          key={column?.name}
          column={column}
          report={report}
        />
      </div>
      <footer className="comparison-status" role="status">
        <span>
          {error ??
            (busy
              ? (activeJob?.message ?? "Preparing comparison…")
              : job?.status === "cancelled"
                ? "Comparison cancelled. Previous results remain available."
                : !report
                  ? "Choose two versions to begin. Files stay on this device."
                  : outdated
                    ? "Showing the last compared versions. Run again to refresh all modules."
                    : "Exact metrics and sample evidence describe the versions shown above.")}
        </span>
        <span>Reference → Current</span>
      </footer>
    </section>
  );
}
