import type { JobUpdate } from "../native/types";
import {
  Activity,
  Check,
  CircleHelp,
  LoaderCircle,
  Square,
} from "lucide-react";
export function JobCenter({
  jobs,
  onCancel,
}: {
  jobs: JobUpdate[];
  onCancel: (id: string) => void;
}) {
  if (!jobs.length) return null;
  return (
    <section className="panel jobs-panel">
      <div className="panel-heading">
        <div>
          <h2>
            <Activity size={16} /> Recent jobs
          </h2>
          <p>Background tasks and their latest status.</p>
        </div>
        <span className="job-count">
          {
            jobs.filter(
              (job) => job.status === "queued" || job.status === "running",
            ).length
          }{" "}
          ACTIVE
        </span>
      </div>
      <div className="job-list">
        {[
          ...jobs.filter(
            (job) => job.status === "queued" || job.status === "running",
          ),
          ...jobs
            .filter(
              (job) => job.status !== "queued" && job.status !== "running",
            )
            .slice(0, 6),
        ].map((job) => (
          <div className="job-row" key={job.jobId}>
            <span className={`job-status ${job.status}`}>
              {job.status === "running" || job.status === "queued" ? (
                <LoaderCircle className="spin" size={15} />
              ) : job.status === "succeeded" ? (
                <Check size={15} />
              ) : (
                <CircleHelp size={15} />
              )}
            </span>
            <div className="job-detail">
              <b>{job.title}</b>
              <small>{job.message || job.stage || job.status}</small>
            </div>
            <span className={`job-label ${job.status}`}>{job.status}</span>
            {(job.status === "running" || job.status === "queued") && (
              <button
                className="cancel-job"
                onClick={() => onCancel(job.jobId)}
              >
                <Square size={12} /> Cancel
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
