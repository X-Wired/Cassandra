import { useId, type ReactNode } from "react";
import { History, ListChecks, ScanLine, Settings2, Clock3 } from "lucide-react";
import {
  ExecutionSummary,
  type ExecutionSummaryProps,
} from "../../shared/ui/ExecutionSummary";
import { RecordJobs } from "./RecordJobs";
import "./record.css";

function RecordCard({
  title,
  subtitle,
  icon,
  children,
}: {
  title: string;
  subtitle: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="record-card" aria-labelledby={id}>
      <header className="record-card-heading">
        <span className="record-card-icon" aria-hidden="true">
          {icon}
        </span>
        <div>
          <h2 id={id}>{title}</h2>
          <p>{subtitle}</p>
        </div>
      </header>
      <div className="record-card-body">{children}</div>
    </section>
  );
}

export function RecordPage(props: ExecutionSummaryProps) {
  const active = props.jobs.filter(
    (job) => job.status === "running" || job.status === "queued",
  ).length;
  return (
    <section className="record-workspace" aria-label="Record">
      <header className="record-heading">
        <div>
          <h1>
            <History size={19} /> Record
          </h1>
          <p>Execution settings, background jobs and retained run reports.</p>
        </div>
        <span>
          {active} active · {props.jobs.length} jobs
        </span>
      </header>
      <div className="record-grid">
        <RecordCard
          title="Jobs"
          subtitle="Active work first, followed by recent jobs"
          icon={<ListChecks size={17} />}
        >
          <RecordJobs jobs={props.jobs} onCancel={props.onCancel} />
        </RecordCard>
        <RecordCard
          title="Settings"
          subtitle="Execution mode, batch size and temporary storage"
          icon={<Settings2 size={17} />}
        >
          <ExecutionSummary {...props} view="Settings" />
        </RecordCard>
        <RecordCard
          title="Preflight"
          subtitle="Latest execution plan and resource estimates"
          icon={<ScanLine size={17} />}
        >
          <ExecutionSummary {...props} view="Preflight" />
        </RecordCard>
        <RecordCard
          title="Last run"
          subtitle="Results, warnings and retained outputs"
          icon={<Clock3 size={17} />}
        >
          <ExecutionSummary {...props} view="Last run" />
        </RecordCard>
      </div>
    </section>
  );
}
