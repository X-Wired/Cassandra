import { useState } from "react";
import type { QualityReport } from "../../shared/native/types";
import { WorkflowTable } from "../../shared/ui/WorkflowPaging";
import { Pager } from "../../shared/ui/Pager";
import { WorkflowTabs } from "../../shared/ui/WorkflowTabs";
import { SchemaChanges } from "../../shared/ui/SchemaChanges";

export function QualityResults({ report }: { report: QualityReport }) {
  const [exampleRule, setExampleRule] = useState(0);
  const examples = report.results.filter((result) => result.examples?.length);
  const index = Math.min(exampleRule, Math.max(0, examples.length - 1));
  const rule = examples[index];
  const headers = report.example_columns ?? [];
  const [columnPage, setColumnPage] = useState(0);
  const start =
    Math.min(columnPage, Math.max(0, Math.ceil(headers.length / 5) - 1)) * 5;
  return (
    <div className="workflow-stack">
      <h2>{report.all_passed ? "All checks passed" : "Contract violations"}</h2>
      <p>
        {report.passed_rules} passed · {report.failed_rules} failed · exact
        full-data counts
      </p>
      <WorkflowTabs
        label="Validation report sections"
        tabs={[
          {
            name: "Rule outcomes",
            content: (
              <WorkflowTable
                label="Rule outcomes"
                headings={[
                  "Rule",
                  "Column",
                  "Outcome",
                  "Violations",
                  "Details",
                ]}
                rows={report.results.map((r) => [
                  r.rule,
                  r.column || "Dataset",
                  r.passed ? "Passed" : "Failed",
                  r.violation_count.toLocaleString(),
                  r.details,
                ])}
              />
            ),
          },
          {
            name: "Schema drift",
            content: <SchemaChanges drift={report.schema_drift} />,
          },
          {
            name: "Example rows",
            content: rule ? (
              <>
                <label>
                  Rule with examples
                  <select
                    value={index}
                    onChange={(event) =>
                      setExampleRule(Number(event.target.value))
                    }
                  >
                    {examples.map((r, i) => (
                      <option key={i} value={i}>
                        {r.rule} · {r.column || "Dataset"}
                      </option>
                    ))}
                  </select>
                </label>
                {headers.length > 5 && (
                  <Pager
                    label="Example columns"
                    offset={start}
                    size={5}
                    total={headers.length}
                    onPage={(offset) => setColumnPage(offset / 5)}
                  />
                )}
                <WorkflowTable
                  key={index}
                  label="Example rows"
                  headings={[
                    "Original row",
                    ...headers.slice(start, start + 5),
                  ]}
                  rows={(rule.examples ?? []).map((row) => [
                    row.row_index + 1,
                    ...row.values.slice(start, start + 5),
                  ])}
                />
              </>
            ) : (
              <p>No example rows in this report.</p>
            ),
          },
        ]}
      />
    </div>
  );
}
