import { useState } from "react";
import { ChartNoAxesCombined, Download } from "lucide-react";
import type { MlModelResult, MlReport } from "../../shared/native/mlTypes";
import { modelNames, taskNames } from "./mlSettings";
import { MlPlotsDialog } from "./MlPlotsDialog";

const metricNames: Record<string, string> = {
  balanced_accuracy: "Balanced accuracy",
  f1_macro: "F1 macro",
  mae: "MAE",
  rmse: "RMSE",
  r2: "R²",
  silhouette: "Silhouette",
};
const formatNumber = (value: number) =>
  new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 }).format(
    value,
  );

function ModelCard({
  name,
  model,
  testRows,
  exporting,
  onExport,
}: {
  name: string;
  model: MlModelResult;
  testRows: number;
  exporting: boolean;
  onExport: () => void;
}) {
  const [plotsTrigger, setPlotsTrigger] = useState<HTMLButtonElement | null>(
    null,
  );
  return (
    <article className="ml-model-result" aria-label={name}>
      <header>
        <h3>{name}</h3>
        {!model.error && (
          <div className="ml-model-actions">
            <button
              type="button"
              className="button secondary small"
              disabled={exporting}
              onClick={onExport}
            >
              <Download size={14} /> Export model
            </button>
            <button
              type="button"
              className="button secondary small"
              disabled={!model.diagnostic}
              title={
                !model.diagnostic
                  ? "No diagnostic plots are available for this model."
                  : undefined
              }
              aria-haspopup="dialog"
              onClick={(event) => setPlotsTrigger(event.currentTarget)}
            >
              <ChartNoAxesCombined size={14} /> Plots
            </button>
          </div>
        )}
      </header>
      {model.error ? (
        <p className="ml-error">{model.error}</p>
      ) : (
        <>
          <dl className="ml-metrics">
            {Object.entries(model.metrics).map(([key, value]) => (
              <div key={key}>
                <dt>{metricNames[key] ?? key}</dt>
                <dd>{value === null ? "Undefined" : formatNumber(value)}</dd>
              </div>
            ))}
          </dl>
          <p className="ml-muted">
            {model.diagnostic?.kind === "clustering"
              ? model.diagnostic.silhouette_rows > 0
                ? "Silhouette · " +
                  model.diagnostic.silhouette_rows.toLocaleString() +
                  " sampled test rows"
                : "Silhouette requires at least two clusters in the test sample."
              : "Metrics cover all " +
                testRows.toLocaleString() +
                " test rows."}
          </p>
          {model.warnings.length > 0 && (
            <p className="ml-muted">
              Fit warnings · {model.warnings.join(", ")}
            </p>
          )}
        </>
      )}
      {plotsTrigger && !model.error && model.diagnostic && (
        <MlPlotsDialog
          name={name}
          diagnostic={model.diagnostic}
          plots={model.plots}
          testRows={testRows}
          trigger={plotsTrigger}
          onClose={() => setPlotsTrigger(null)}
        />
      )}
    </article>
  );
}

export function MlResults({
  report,
  onExport,
  exporting,
}: {
  report: MlReport;
  onExport: (index: number) => void;
  exporting: boolean;
}) {
  const { training, request, summary } = report;
  const sourceNames = new Map(
    request.sources.map(({ id, alias }) => [id, alias]),
  );
  return (
    <div className="ml-results">
      <header>
        <h2>{taskNames[summary.task]} results</h2>
        <p className="ml-muted">
          {new Date(summary.started_unix_ms).toLocaleString()} ·{" "}
          {summary.status}
        </p>
      </header>
      {report.error && (
        <p className="ml-error" role="alert">
          {report.error}
        </p>
      )}
      {training && (
        <>
          <dl className="ml-metrics">
            <div>
              <dt>Training rows</dt>
              <dd>{training.train_rows.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Test rows</dt>
              <dd>{training.test_rows.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Excluded target rows</dt>
              <dd>{training.excluded_rows.toLocaleString()}</dd>
            </div>
          </dl>
          {training.models.map((model, index) => {
            const algorithm = request.models[index]?.algorithm;
            return (
              <ModelCard
                key={summary.id + ":" + index}
                name={
                  algorithm ? modelNames[algorithm] : "Model " + (index + 1)
                }
                model={model}
                testRows={training.test_rows}
                exporting={exporting}
                onExport={() => onExport(index)}
              />
            );
          })}
        </>
      )}
      <details className="ml-run-details">
        <summary>Run configuration and source rows</summary>
        <p>
          {request.split.kind} split · {request.split.test_percent}% requested
          for test · seed {request.seed}
        </p>
        {request.split.kind !== "random" && (
          <p>Evaluation column · {request.split.column}</p>
        )}
        {request.target && <p>Target · {request.target}</p>}
        <p>Predictors · {request.predictors.join(", ")}</p>
        <ul>
          {request.models.map((model) => (
            <li key={model.algorithm}>
              {modelNames[model.algorithm]} ·{" "}
              {Object.entries(model)
                .filter(([key]) => key !== "algorithm")
                .map(([key, value]) => key + " " + value)
                .join(" · ")}
            </li>
          ))}
        </ul>
        <ul>
          {report.sources.map(({ source_id, rows }) => (
            <li key={source_id}>
              {sourceNames.get(source_id) ?? source_id} ·{" "}
              {rows.toLocaleString()} rows
            </li>
          ))}
        </ul>
        {report.joins.map((join) => (
          <p key={join.source_id}>
            {sourceNames.get(join.source_id)} ·{" "}
            {join.left_rows.toLocaleString()} left /{" "}
            {join.right_rows.toLocaleString()} right ·{" "}
            {join.matched_left.toLocaleString()} left /{" "}
            {join.matched_right.toLocaleString()} right matched ·{" "}
            {join.discarded_left.toLocaleString()} left /{" "}
            {join.discarded_right.toLocaleString()} right discarded ·{" "}
            {join.output_rows.toLocaleString()} output rows
          </p>
        ))}
      </details>
    </div>
  );
}
