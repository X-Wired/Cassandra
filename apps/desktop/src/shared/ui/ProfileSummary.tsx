import type { DatasetProfile } from "../native/types";
import { WorkflowTable } from "./WorkflowPaging";

export function ProfileSummary({ profile }: { profile: DatasetProfile }) {
  return (
    <>
      <h2>Complete dataset � exact aggregates</h2>
      <p>
        {profile.row_count.toLocaleString()} rows � {profile.column_count}{" "}
        columns
      </p>
      <WorkflowTable
        label="Column aggregates"
        headings={[
          "Column",
          "Type",
          "Non-null",
          "Null",
          "Non-finite",
          "Mean",
          "Std",
          "Min",
          "Max",
        ]}
        rows={profile.exact_columns.map((c) => [
          c.name,
          c.data_type,
          c.non_null_count.toLocaleString(),
          c.null_count.toLocaleString(),
          c.non_finite_count.toLocaleString(),
          ...[c.mean, c.std, c.min, c.max].map(
            (n) => n?.toPrecision(5) ?? "N/A",
          ),
        ])}
      />
    </>
  );
}
