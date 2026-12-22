import { useEffect, useRef } from "react";
import type {
  NeuralEpoch,
  NeuralEvaluation,
  NeuralModelSelection,
  NeuralPartitions,
  NeuralTask,
} from "../../shared/native/neural";

const number = (value: number) =>
  value.toLocaleString(undefined, { maximumSignificantDigits: 5 });
const percentage = (value: number) => (value * 100).toFixed(2) + "%";
type Series = { name: string; color: string; points: [number, number][] };

function Chart({
  label,
  series,
  scatter,
  xLabel,
  yLabel,
}: {
  label: string;
  series: Series[];
  scatter?: boolean;
  xLabel: string;
  yLabel: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    if (!node || !series.some(({ points }) => points.length)) return;
    const draw = () => {
      const context = node.getContext("2d");
      if (!context) return;
      const width = Math.max(100, node.clientWidth);
      const height = Math.max(100, node.clientHeight);
      const pixelRatio = window.devicePixelRatio || 1;
      node.width = width * pixelRatio;
      node.height = height * pixelRatio;
      context.scale(pixelRatio, pixelRatio);
      const points = series.flatMap((line) => line.points);
      const xs = points.map(([x]) => x),
        ys = points.map(([, y]) => y);
      const xMin = Math.min(...xs),
        xMax = Math.max(...xs);
      const yMin = scatter ? Math.min(...ys) : Math.min(0, ...ys);
      const yMax = Math.max(...ys);
      const style = getComputedStyle(node);
      const left = 68,
        right = width - 18,
        top = 12,
        bottom = height - 42;
      const fraction = (value: number, low: number, high: number) => {
        if (low === high) return 0.5;
        const scale = Math.max(1, Math.abs(low), Math.abs(high));
        return (value / scale - low / scale) / (high / scale - low / scale);
      };
      const xPosition = (x: number) =>
        left + fraction(x, xMin, xMax) * (right - left);
      const yPosition = (y: number) =>
        bottom - fraction(y, yMin, yMax) * (bottom - top);
      const color = (variable: string) =>
        style.getPropertyValue(variable).trim();
      context.font = "11px system-ui";
      context.fillStyle = color("--muted");
      context.strokeStyle = color("--line2");
      context.textAlign = "right";
      for (let i = 0; i <= 4; i++) {
        const position = bottom - ((bottom - top) * i) / 4;
        context.beginPath();
        context.moveTo(left, position);
        context.lineTo(right, position);
        context.stroke();
        context.fillText(
          number(yMin * (1 - i / 4) + (yMax * i) / 4),
          left - 6,
          position + 4,
          54,
        );
      }
      context.textAlign = "left";
      context.fillText(number(xMin), left, bottom + 15);
      context.textAlign = "right";
      if (xMax !== xMin) context.fillText(number(xMax), right, bottom + 15);
      context.textAlign = "center";
      context.fillText(xLabel, (left + right) / 2, height - 8);
      context.save();
      context.translate(12, (top + bottom) / 2);
      context.rotate(-Math.PI / 2);
      context.fillText(yLabel, 0, 0);
      context.restore();
      for (const line of series) {
        context.strokeStyle = context.fillStyle = color(line.color);
        context.lineWidth = 2;
        context.beginPath();
        line.points.forEach(([x, y], index) => {
          const px = xPosition(x),
            py = yPosition(y);
          if (scatter || line.points.length === 1) {
            context.moveTo(px + 3, py);
            context.arc(px, py, 3, 0, Math.PI * 2);
          } else if (index === 0) context.moveTo(px, py);
          else context.lineTo(px, py);
        });
        if (scatter || line.points.length === 1) context.fill();
        else context.stroke();
      }
    };
    const observer = new ResizeObserver(draw);
    observer.observe(node);
    draw();
    return () => observer.disconnect();
  }, [series, scatter, xLabel, yLabel]);
  return (
    <figure className="neural-chart">
      <figcaption>{label}</figcaption>
      <canvas ref={canvas} role="img" aria-label={label} />
      {series.length > 1 && (
        <div className="neural-legend">
          {series.map(({ name, color }) => (
            <span key={name} style={{ color: "var(" + color + ")" }}>
              {name}
            </span>
          ))}
        </div>
      )}
    </figure>
  );
}

export function NeuralMetrics({
  task,
  epochs,
  partitions,
  evaluation,
  selection,
}: {
  task: NeuralTask;
  epochs: NeuralEpoch[];
  partitions: NeuralPartitions | null;
  evaluation: NeuralEvaluation | undefined;
  selection: NeuralModelSelection | null | undefined;
}) {
  const metric = task === "classification" ? "Accuracy" : "MAE";
  const formatScore = task === "classification" ? percentage : number;
  const series = (
    train: "train_loss" | "train_score",
    validation: "validation_loss" | "validation_score",
  ): Series[] => [
    {
      name: "Training",
      color: "--purple",
      points: epochs.map((point) => [point.epoch, point[train]]),
    },
    {
      name: "Validation",
      color: "--green",
      points: epochs.map((point) => [point.epoch, point[validation]]),
    },
  ];
  return (
    <div className="neural-metrics">
      {selection && (
        <p>
          {selection.stopped_early &&
            "Early stopping ended training after " +
              epochs.length +
              " epochs. "}
          Restored epoch {selection.best_epoch} with the lowest validation loss.
        </p>
      )}
      {partitions && (
        <p>
          {partitions.train_rows.toLocaleString()} training ·{" "}
          {partitions.validation_rows.toLocaleString()} validation ·{" "}
          {partitions.test_rows.toLocaleString()} test ·{" "}
          {partitions.excluded_rows.toLocaleString()} excluded
        </p>
      )}
      {epochs.length === 0 ? (
        <p>Epoch metrics appear once training starts.</p>
      ) : (
        <>
          <Chart
            label={
              task === "classification"
                ? "Cross-entropy loss"
                : "Loss on standardized target"
            }
            series={series("train_loss", "validation_loss")}
            xLabel="Epoch"
            yLabel="Loss"
          />
          <Chart
            label={metric + " by epoch"}
            series={series("train_score", "validation_score")}
            xLabel="Epoch"
            yLabel={metric}
          />
          <details className="neural-metric-table">
            <summary>Epoch values</summary>
            <table>
              <thead>
                <tr>
                  <th>Epoch</th>
                  <th>Train loss</th>
                  <th>Validation loss</th>
                  <th>Train {metric}</th>
                  <th>Validation {metric}</th>
                </tr>
              </thead>
              <tbody>
                {epochs.map((point) => (
                  <tr key={point.epoch}>
                    <th scope="row">{point.epoch}</th>
                    <td>{number(point.train_loss)}</td>
                    <td>{number(point.validation_loss)}</td>
                    <td>{formatScore(point.train_score)}</td>
                    <td>{formatScore(point.validation_score)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
      {evaluation?.kind === "classification" && partitions && (
        <section className="neural-evaluation">
          <h3>Test evaluation</h3>
          <p>
            Accuracy {percentage(evaluation.accuracy)} · Macro F1{" "}
            {number(evaluation.macro_f1)}
          </p>
          <div className="neural-metric-table">
            <table>
              <caption>
                Confusion matrix · actual rows and predicted columns
              </caption>
              <thead>
                <tr>
                  <th scope="col">Actual</th>
                  {partitions.labels.map((label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {evaluation.matrix.map((line, index) => (
                  <tr key={index}>
                    <th scope="row">{partitions.labels[index]}</th>
                    {line.map((count, column) => (
                      <td key={column} data-diagonal={index === column}>
                        {count.toLocaleString()}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {evaluation?.kind === "regression" && (
        <section className="neural-evaluation">
          <h3>Test evaluation</h3>
          <p>
            MAE {number(evaluation.mae)} · RMSE {number(evaluation.rmse)}
          </p>
          <Chart
            label="Predicted vs. actual"
            xLabel="Actual"
            yLabel="Predicted"
            scatter
            series={[
              {
                name: "Test predictions",
                color: "--blue",
                points: evaluation.points,
              },
            ]}
          />
          <p>
            {evaluation.points.length.toLocaleString()} of{" "}
            {partitions?.test_rows.toLocaleString()} test rows shown.
          </p>
        </section>
      )}
    </div>
  );
}
