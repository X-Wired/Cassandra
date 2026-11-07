import type { ComparisonReport } from "../../shared/native/types";
import { PageItems } from "../../shared/ui/WorkflowPaging";
import {
  columnChange,
  inputName,
  inputPath,
  number,
  pair,
  schemaRows,
} from "./comparisonModel";

export function ComparisonSummary({
  report,
  status,
  ready,
}: {
  report: ComparisonReport | null;
  ready: boolean;
  status: "current" | "outdated" | "updating" | "failed" | "cancelled";
}) {
  const differences =
    report?.columns.filter(
      (column) => columnChange(column) !== "No observed change",
    ).length ?? 0;
  const schemaChanges = report ? schemaRows(report).length : 0;
  const delta = report ? report.right_rows - report.left_rows : null;
  return (
    <section className="comparison-summary" aria-label="Comparison summary">
      <div className="comparison-summary-story">
        <div>
          <span className="comparison-eyebrow">02 · Understand the impact</span>
          <h2>
            {report
              ? `${differences} ${differences === 1 ? "column has" : "columns have"} observed differences`
              : "Your comparison starts here"}
          </h2>
        </div>
        <span
          className={`comparison-report-state${status !== "current" ? " outdated" : ""}`}
        >
          {report
            ? {
                current: "Results for selected versions",
                outdated: "Previous comparison · run again to update",
                updating: "Previous comparison · updating…",
                failed: "Previous comparison · latest attempt failed",
                cancelled: "Previous comparison · last attempt cancelled",
              }[status]
            : status === "updating"
              ? "Comparing selected versions…"
              : ready
                ? "Ready to compare"
                : "Waiting for two versions"}
        </span>
      </div>
      <div className="comparison-metrics">
        <div>
          <span>Rows · exact</span>
          <strong>
            {report ? pair(report.left_rows, report.right_rows) : "— → —"}
          </strong>
          <small>
            {delta == null
              ? "Reference → Current"
              : `${delta > 0 ? "+" : ""}${number(delta)} ${Math.abs(delta) === 1 ? "row" : "rows"}`}
          </small>
        </div>
        <div>
          <span>Columns</span>
          <strong>
            {report
              ? `${report.columns.filter((c) => c.left).length} → ${report.columns.filter((c) => c.right).length}`
              : "— → —"}
          </strong>
          <small>Reference → Current</small>
        </div>
        <div>
          <span>Schema changes</span>
          <strong>{report ? schemaChanges : "—"}</strong>
          <small>
            {report
              ? `${report.schema_drift.unexpected_columns.length} added · ${report.schema_drift.missing_columns.length} removed · ${report.schema_drift.type_mismatches.length} retyped`
              : "Added, removed or changed types"}
          </small>
        </div>
        <div>
          <span>Sample rows</span>
          <strong>
            {report
              ? pair(
                  report.left_sampling.sampled_rows,
                  report.right_sampling.sampled_rows,
                )
              : "— → —"}
          </strong>
          <small>
            {report
              ? `Seeds ${report.left_sampling.seed} / ${report.right_sampling.seed}`
              : "Distributions and cardinality"}
          </small>
        </div>
      </div>
      {report && (
        <div
          className="comparison-provenance"
          title={`Reference: ${inputPath(report.left_source)}; Current: ${inputPath(report.right_source)}`}
        >
          Last compared: {inputName(report.left_source)} →{" "}
          {inputName(report.right_source)}
        </div>
      )}
      {report && report.warnings.length > 0 && (
        <div className="comparison-warnings">
          <PageItems
            items={report.warnings}
            label="Comparison notes"
            render={(warning, index) => (
              <p key={index} title={warning}>
                {warning}
              </p>
            )}
          />
        </div>
      )}
    </section>
  );
}
