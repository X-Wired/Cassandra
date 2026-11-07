import { useState } from "react";
import type {
  ColumnComparison,
  ComparisonReport,
} from "../../shared/native/types";
import { WorkflowTable } from "../../shared/ui/WorkflowPaging";
import { Pager } from "../../shared/ui/Pager";
import { columnChange, number, pair } from "./comparisonModel";

export function ComparisonEvidence({
  column,
  report,
}: {
  column: ColumnComparison | undefined;
  report: ComparisonReport | null;
}) {
  return (
    <section
      className="comparison-panel comparison-evidence"
      aria-label="Column evidence"
    >
      <header>
        <div>
          <span className="comparison-eyebrow">04 · Inspect the evidence</span>
          <h2 title={column?.name}>{column?.name ?? "Column evidence"}</h2>
        </div>
        <span>{column ? columnChange(column) : "Select a column"}</span>
      </header>
      {!column || !report ? (
        <div className="comparison-empty comparison-evidence-empty">
          <b>Follow a change through the data</b>
          <span>
            Select a compared column to see exact metrics and sampled
            distributions together.
          </span>
        </div>
      ) : (
        <div className="comparison-evidence-body">
          <div className="comparison-legend">
            <span className="reference">Reference</span>
            <span className="current">Current</span>
            <small>Reference → Current</small>
          </div>
          <div className="comparison-column-metrics">
            <Metric
              label="Nulls · exact"
              value={pair(column.left?.null_count, column.right?.null_count)}
            />
            <Metric
              label="Mean · exact"
              value={pair(column.left?.mean, column.right?.mean)}
            />
            <Metric
              label="Min / max · exact"
              value={`${number(column.left?.min)} / ${number(column.left?.max)} → ${number(column.right?.min)} / ${number(column.right?.max)}`}
            />
            <Metric
              label="Distinct values · sample"
              value={pair(
                column.sampled_left_unique,
                column.sampled_right_unique,
              )}
            />
          </div>
          <div className="comparison-distribution-heading">
            <h3>Sampled distributions</h3>
            <span title="Kolmogorov–Smirnov distance on the samples. No significance threshold is applied.">
              {column.numeric
                ? `KS distance ${number(column.numeric.ks_distance)}`
                : column.categorical
                  ? "Shared categories"
                  : "No paired sample"}
            </span>
          </div>
          <p className="comparison-method">
            Counts within each sample ·{" "}
            {pair(
              report.left_sampling.sampled_rows,
              report.right_sampling.sampled_rows,
            )}{" "}
            sampled rows. Distributions and distinct values describe these
            samples.
          </p>
          <ComparisonDistribution key={column.name} column={column} />
        </div>
      )}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span>{label}</span>
      <strong title={value}>{value}</strong>
    </div>
  );
}

function ComparisonDistribution({ column }: { column: ColumnComparison }) {
  const [offset, setOffset] = useState(0);
  const numeric = column.numeric;
  const categorical = column.categorical;
  if (numeric && numeric.left_counts.length) {
    const max = Math.max(1, ...numeric.left_counts, ...numeric.right_counts);
    const binWidth = 600 / numeric.left_counts.length;
    return (
      <>
        <figure className="comparison-histogram">
          <svg
            viewBox="0 0 620 126"
            role="img"
            aria-label={`Sample histogram for ${column.name}`}
            preserveAspectRatio="none"
          >
            <title>
              {column.name}: reference and current sample counts on shared bins
            </title>
            <line x1="10" y1="112" x2="610" y2="112" stroke="#3a3b49" />
            {numeric.left_counts.map((count, index) => (
              <g key={index}>
                <title>{`${number(numeric.edges[index])} to ${number(numeric.edges[index + 1])}: reference ${count}, current ${numeric.right_counts[index] ?? 0}`}</title>
                <rect
                  x={10 + index * binWidth}
                  y={112 - (count / max) * 100}
                  width={Math.max(1, binWidth * 0.43)}
                  height={(count / max) * 100}
                  fill="#68c8b7"
                  rx="1"
                />
                <rect
                  x={10 + index * binWidth + binWidth * 0.46}
                  y={112 - ((numeric.right_counts[index] ?? 0) / max) * 100}
                  width={Math.max(1, binWidth * 0.43)}
                  height={((numeric.right_counts[index] ?? 0) / max) * 100}
                  fill="#a996ff"
                  rx="1"
                />
              </g>
            ))}
          </svg>
          <figcaption>
            <span>{number(numeric.edges[0])}</span>
            <span>Shared numeric bins</span>
            <span>{number(numeric.edges[numeric.edges.length - 1])}</span>
          </figcaption>
        </figure>
        <details className="comparison-distribution-values">
          <summary>Inspect sample bin counts</summary>
          <div>
            <WorkflowTable
              label="Sample histogram values"
              headings={["Shared bin", "Reference", "Current"]}
              rows={numeric.left_counts.map((count, index) => [
                `${number(numeric.edges[index])} – ${number(numeric.edges[index + 1])}`,
                count,
                numeric.right_counts[index] ?? 0,
              ])}
            />
          </div>
        </details>
      </>
    );
  }
  if (categorical && categorical.categories.length) {
    const size = 5;
    const start = Math.min(
      offset,
      Math.max(0, Math.ceil(categorical.categories.length / size) - 1) * size,
    );
    const max = Math.max(
      1,
      ...categorical.left_counts,
      ...categorical.right_counts,
    );
    return (
      <div className="comparison-categories">
        <div
          role="img"
          aria-label={`Sample category frequencies for ${column.name}`}
        >
          {categorical.categories
            .slice(start, start + size)
            .map((name, position) => {
              const index = start + position;
              const label =
                index === categorical.other_index
                  ? "Other (remaining categories)"
                  : name;
              const left = categorical.left_counts[index] ?? 0;
              const right = categorical.right_counts[index] ?? 0;
              return (
                <div
                  className="comparison-category"
                  key={index}
                  title={`${label}: reference ${left}, current ${right}`}
                >
                  <span>{label}</span>
                  <div>
                    <i style={{ width: `${(left / max) * 100}%` }} />
                    <i style={{ width: `${(right / max) * 100}%` }} />
                  </div>
                  <small>{pair(left, right)}</small>
                </div>
              );
            })}
        </div>
        <Pager
          label="Sample categories"
          offset={start}
          size={size}
          total={categorical.categories.length}
          onPage={setOffset}
        />
      </div>
    );
  }
  return (
    <p className="comparison-empty">
      {!column.left || !column.right
        ? "This column exists in only one version. There is no paired distribution to compare."
        : numeric
          ? "No finite numeric values are available in the compared samples."
          : "No comparable sampled distribution is available for these column types."}
    </p>
  );
}
