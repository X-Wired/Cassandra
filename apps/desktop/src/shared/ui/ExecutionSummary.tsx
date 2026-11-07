import { useState, type ReactNode } from "react";
import { Square } from "lucide-react";
import type { ExecutionPlan, JobUpdate, RunReport } from "../native/types";
import { Pager } from "./Pager";
import "./execution.css";

export type ExecutionSummaryProps = {
  settings: ReactNode;
  plan: ExecutionPlan | null;
  latestRun: RunReport | null;
  jobs: JobUpdate[];
  onCancel: (id: string) => void;
};

export function ExecutionSummary({
  view,
  settings,
  plan,
  latestRun: run,
  jobs,
  onCancel,
}: ExecutionSummaryProps & { view: string }) {
  const [offset, setOffset] = useState(0);
  if (view === "Settings")
    return <div className="execution-settings">{settings}</div>;
  const ordered = [
    ...jobs.filter(
      (job) => job.status === "queued" || job.status === "running",
    ),
    ...jobs.filter(
      (job) => job.status !== "queued" && job.status !== "running",
    ),
  ];
  if (view === "Jobs") {
    const index = Math.min(offset, Math.max(0, ordered.length - 1)),
      job = ordered[index];
    return job ? (
      <div className="execution">
        <div className="execution-job-detail">
          <strong title={job.title}>{job.title}</strong>
          <span className={`execution-job-status ${job.status}`}>
            {job.status}
          </span>
          <p title={job.error?.message ?? job.message ?? job.stage}>
            {job.error?.message ?? job.message ?? job.stage}
          </p>
          <small>Stage: {job.stage || job.status}</small>
          {(job.status === "running" || job.status === "queued") && (
            <button
              className="button secondary small"
              onClick={() => onCancel(job.jobId)}
            >
              <Square size={12} /> Cancel job
            </button>
          )}
        </div>
        <Pager
          label="Jobs"
          offset={index}
          size={1}
          total={ordered.length}
          onPage={setOffset}
        />
      </div>
    ) : (
      <div className="execution-empty">Background jobs will appear here.</div>
    );
  }
  const report = view === "Preflight" ? plan : run;
  if (!report)
    return (
      <div className="execution-empty">
        {view === "Preflight"
          ? "Run a workflow to inspect its execution plan."
          : "The latest execution report will remain available here."}
      </div>
    );
  const metrics: [string, string][] =
    view === "Preflight" && plan
      ? [
          ["Mode", plan.resolved_mode],
          ["Batch rows", plan.batch_rows.toLocaleString()],
          ["Input bytes", plan.input_bytes.toLocaleString()],
          ["Expanded bytes", plan.estimated_expanded_bytes.toLocaleString()],
          ["Additional passes", String(plan.additional_passes)],
          ["Temporary files", plan.uses_temporary_files ? "Yes" : "No"],
        ]
      : run
        ? [
            ["Status", run.status],
            ["Duration", `${(run.duration_ms / 1000).toFixed(2)} s`],
            ["Mode", run.plan.resolved_mode],
            ["Rows returned", run.result_rows?.toLocaleString() ?? "N/A"],
            ["Rows written", run.rows_written?.toLocaleString() ?? "N/A"],
            [
              "Workspace peak",
              `${(run.peak_workspace_bytes / 1024 / 1024).toFixed(1)} MiB`,
            ],
          ]
        : [];
  const notes =
    view === "Preflight"
      ? [...(plan?.warnings ?? []), ...(plan?.global_operations ?? [])]
      : [
          ...(run?.error ? [run.error.message] : []),
          ...(run?.warnings ?? []),
          ...(run?.outputs ?? []),
          ...(run?.stages.map(
            (stage) => `${stage.name}: ${stage.duration_ms} ms`,
          ) ?? []),
        ];
  const index = Math.min(offset, Math.max(0, notes.length - 1));
  return (
    <div className="execution">
      <p className="execution-caption">
        {view === "Preflight"
          ? "Latest workflow plan"
          : `${run?.workflow} · latest run`}
      </p>
      <dl className="execution-metrics">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd title={value}>{value}</dd>
          </div>
        ))}
      </dl>
      {!!notes.length && (
        <div className="execution-notes">
          <p
            title={notes[index]}
            role={
              view === "Last run" && run?.error && index === 0
                ? "alert"
                : undefined
            }
          >
            {notes[index]}
          </p>
          <Pager
            label={view === "Preflight" ? "Plan notes" : "Run notes"}
            offset={index}
            size={1}
            total={notes.length}
            onPage={setOffset}
          />
        </div>
      )}
    </div>
  );
}
