import type { MlDiagnostic } from "../../shared/native/mlTypes";
import { colors, formatNumber, Scatter, CountBars } from "./MlCharts";

export function MlPlots({
  value,
  testRows,
}: {
  value: MlDiagnostic;
  testRows: number;
}) {
  switch (value.kind) {
    case "classification": {
      const peak = Math.max(1, ...value.matrix.flat());
      return (
        <>
          <figure className="ml-chart">
            <figcaption>
              <strong>Confusion matrix</strong>
              <small>{testRows.toLocaleString()} test rows</small>
            </figcaption>
            <div
              className="ml-matrix"
              tabIndex={0}
              role="region"
              aria-label="Confusion matrix values"
            >
              <table aria-label="Confusion matrix">
                <thead>
                  <tr>
                    <th scope="col">Actual ↓ / Predicted →</th>
                    {value.labels.map((label, index) => (
                      <th key={index} scope="col" title={label}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {value.matrix.map((row, index) => (
                    <tr key={index}>
                      <th scope="row" title={value.labels[index]}>
                        {value.labels[index]}
                      </th>
                      {row.map((count, column) => (
                        <td
                          key={column}
                          style={{
                            background:
                              "rgb(123 105 228 / " +
                              (0.07 + (0.45 * count) / peak) +
                              ")",
                          }}
                        >
                          {count.toLocaleString()}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </figure>
          <ClassScores value={value} testRows={testRows} />
        </>
      );
    }
    case "regression":
      return (
        <>
          <Scatter
            title="Actual vs. predicted"
            x={value.actual}
            y={value.predicted}
            xLabel="Actual"
            yLabel="Predicted"
            reference="identity"
          />
          <Scatter
            title="Residuals"
            x={value.predicted}
            y={value.residual}
            xLabel="Predicted"
            yLabel="Actual − predicted"
            reference="zero"
          />
          <CountBars
            title="Residual distribution"
            detail={`${value.residual.length.toLocaleString()} of ${testRows.toLocaleString()} test rows`}
            bars={residualBins(value.residual)}
          />
        </>
      );
    case "clustering":
      return (
        <>
          <Scatter
            title="Cluster projection"
            x={value.x}
            y={value.y}
            xLabel="Principal component 1"
            yLabel={
              value.components === 2
                ? "Principal component 2"
                : "Baseline (one component)"
            }
            labels={value.labels}
          />
          <CountBars
            title="Cluster sizes"
            detail={`All ${testRows.toLocaleString()} test rows`}
            bars={value.clusters.map(({ label, count }) => ({
              label: `Cluster ${label + 1}`,
              count,
              color: colors[label % colors.length],
            }))}
          />
          <p className="ml-muted ml-plot-note">
            The projection shows {value.x.length.toLocaleString()} of{" "}
            {testRows.toLocaleString()} test rows. Cluster sizes include the
            entire test partition.
          </p>
        </>
      );
  }
}

function ClassScores({
  value,
  testRows,
}: {
  value: Extract<MlDiagnostic, { kind: "classification" }>;
  testRows: number;
}) {
  return (
    <figure className="ml-chart">
      <figcaption>
        <strong>Scores by class</strong>
        <small>All {testRows.toLocaleString()} test rows</small>
      </figcaption>
      <ul className="ml-class-scores" aria-label="Scores by class" tabIndex={0}>
        {value.labels.map((label, index) => {
          const correct = value.matrix[index][index];
          const actual = value.matrix[index].reduce(
            (sum, count) => sum + count,
            0,
          );
          const predicted = value.matrix.reduce(
            (sum, row) => sum + row[index],
            0,
          );
          const scores = [
            {
              label: "Precision",
              score: predicted ? correct / predicted : null,
              color: colors[0],
            },
            {
              label: "Recall",
              score: actual ? correct / actual : null,
              color: colors[1],
            },
            {
              label: "F1",
              score:
                actual + predicted
                  ? (2 * correct) / (actual + predicted)
                  : null,
              color: colors[2],
            },
          ];
          return (
            <li key={index}>
              <header>
                <strong title={label}>{label}</strong>
                <small>{actual.toLocaleString()} actual rows</small>
              </header>
              <dl>
                {scores.map(({ label: metric, score, color }) => (
                  <div key={metric}>
                    <dt>{metric}</dt>
                    <dd>
                      <span className="ml-bar-track" aria-hidden="true">
                        <span
                          style={{
                            width: `${100 * (score ?? 0)}%`,
                            background: color,
                          }}
                        />
                      </span>
                      <span>
                        {score === null
                          ? "Undefined"
                          : `${(100 * score).toFixed(1)}%`}
                      </span>
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          );
        })}
      </ul>
      <p className="ml-muted">
        Precision measures correct predicted labels; recall measures recovered
        actual labels. F1 balances both.
      </p>
    </figure>
  );
}

function residualBins(values: number[]) {
  if (!values.length) return [];
  const scale = Math.max(...values.map(Math.abs)) || 1;
  const normalized = values.map((value) => value / scale);
  const min = Math.min(...normalized),
    max = Math.max(...normalized);
  if (min === max)
    return [{ label: formatNumber(min * scale), count: values.length }];
  const size = Math.min(12, Math.ceil(Math.sqrt(values.length)));
  const width = (max - min) / size;
  const bins = Array.from({ length: size }, (_, index) => ({
    label: `${formatNumber((min + index * width) * scale)} to ${formatNumber((index === size - 1 ? max : min + (index + 1) * width) * scale)}`,
    count: 0,
  }));
  normalized.forEach((value) => {
    bins[Math.min(size - 1, Math.floor((value - min) / width))].count++;
  });
  return bins;
}
