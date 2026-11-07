import { useState } from "react";
import { Square } from "lucide-react";
import type { JobUpdate } from "../../shared/native/types";
import { Pager } from "../../shared/ui/Pager";
import { useTableCapacity } from "../../shared/ui/useTableCapacity";

const active = (job: JobUpdate) =>
  job.status === "running" || job.status === "queued";

export function RecordJobs({
  jobs,
  onCancel,
}: {
  jobs: JobUpdate[];
  onCancel: (id: string) => void;
}) {
  const { ref, capacity } = useTableCapacity("record-jobs", 64, 0);
  const [offset, setOffset] = useState(0);
  const ordered = [
    ...jobs.filter(active),
    ...jobs.filter((job) => !active(job)),
  ];
  const start =
    Math.min(
      Math.floor(offset / capacity),
      Math.max(0, Math.ceil(ordered.length / capacity) - 1),
    ) * capacity;
  return (
    <div className="record-jobs">
      <div className="record-jobs-viewport" ref={ref}>
        {ordered.length ? (
          <ul className="record-jobs-list" aria-label="Background jobs">
            {ordered.slice(start, start + capacity).map((job) => {
              const message = job.error?.message ?? job.message ?? job.stage;
              return (
                <li className="record-job" key={job.jobId}>
                  <div className="record-job-content">
                    <div className="record-job-heading">
                      <strong title={job.title}>{job.title}</strong>
                      <span className={`execution-job-status ${job.status}`}>
                        {job.status}
                      </span>
                    </div>
                    <p
                      className={job.error ? "record-job-error" : undefined}
                      title={message}
                    >
                      {message || "Waiting for an update"}
                    </p>
                    <small
                      title={`${job.kind} · ${job.jobId} · Stage: ${job.stage || job.status}`}
                    >
                      {job.kind.replace(/_/g, " ")} · {job.jobId} · Stage:{" "}
                      {job.stage || job.status}
                    </small>
                  </div>
                  {active(job) && (
                    <button
                      className="record-job-cancel"
                      aria-label={`Cancel job ${job.jobId}`}
                      title={`Cancel ${job.title}`}
                      onClick={() => onCancel(job.jobId)}
                    >
                      <Square size={11} />
                      <span>Cancel</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="execution-empty">
            Background jobs will appear here.
          </div>
        )}
      </div>
      <Pager
        label="Jobs"
        offset={start}
        size={capacity}
        total={ordered.length}
        onPage={setOffset}
      />
    </div>
  );
}
