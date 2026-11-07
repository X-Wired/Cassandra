import type { SchemaDrift } from "../native/types";
import { WorkflowTable } from "./WorkflowPaging";

export function SchemaChanges({ drift }: { drift: SchemaDrift | null }) {
  if (!drift) return <p>No schema comparison is available.</p>;
  return (
    <>
      <p>{drift.is_drifted ? "Schema changed" : "Schema matches"}</p>
      <WorkflowTable
        label="Schema changes"
        headings={[
          "Column",
          "Change",
          "Expected / previous",
          "Actual / current",
        ]}
        rows={[
          ...drift.missing_columns.map((name) => [
            name,
            "Missing",
            "Present",
            "Missing",
          ]),
          ...drift.unexpected_columns.map((name) => [
            name,
            "Added",
            "Missing",
            "Present",
          ]),
          ...drift.type_mismatches.map(([name, expected, actual]) => [
            name,
            "Type changed",
            expected,
            actual,
          ]),
        ]}
      />
    </>
  );
}
