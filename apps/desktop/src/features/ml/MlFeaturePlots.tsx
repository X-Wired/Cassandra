import { useState } from "react";
import type { MlDiagnostic, MlPlotData } from "../../shared/native/mlTypes";
import { Pager } from "../../shared/ui/Pager";
import { colors, formatNumber, Scatter, CountBars } from "./MlCharts";

type View = "pairs" | "outcomes" | "projection";
type Plot = {
  title: string;
  x: (number | null)[];
  y: (number | null)[];
  xLabel: string;
  yLabel: string;
  labels?: number[];
};

export function MlFeaturePlots({
  data,
  diagnostic,
  testRows,
}: {
  data: MlPlotData;
  diagnostic: MlDiagnostic;
  testRows: number;
}) {
  const [view, setView] = useState<View>(
    data.features.length >= 2
      ? "pairs"
      : data.features.length
        ? "outcomes"
        : "projection",
  );
  const [offset, setOffset] = useState(0);
  const isClass = diagnostic.kind === "classification";
  const outcomeLabels =
    diagnostic.kind === "classification" ? diagnostic.labels : [];
  const pointLabels = data.predicted.map((value, index) =>
    isClass
      ? `Actual: ${outcomeLabels[data.actual?.[index] ?? 0]} · Predicted: ${outcomeLabels[value]}`
      : diagnostic.kind === "clustering"
        ? `Cluster ${value + 1}`
        : `Actual: ${formatNumber(data.actual?.[index] ?? 0)} · Predicted: ${formatNumber(value)}`,
  );
  const labels = diagnostic.kind === "regression" ? undefined : data.predicted;
  const plots: Plot[] = [];
  if (view === "pairs") {
    data.features.forEach((left, index) =>
      data.features
        .slice(index + 1)
        .forEach((right) =>
          plots.push({
            title: `${left.name} vs. ${right.name}`,
            x: left.values,
            y: right.values,
            xLabel: left.name,
            yLabel: right.name,
            labels,
          }),
        ),
    );
  } else if (view === "outcomes") {
    for (const feature of data.features) {
      if (data.actual)
        plots.push({
          title: `${feature.name} vs. actual`,
          x: feature.values,
          y: data.actual,
          xLabel: feature.name,
          yLabel: isClass ? "Actual class index" : "Actual",
          labels: isClass ? data.actual : undefined,
        });
      plots.push({
        title: `${feature.name} vs. predicted`,
        x: feature.values,
        y: data.predicted,
        xLabel: feature.name,
        yLabel: isClass
          ? "Predicted class index"
          : diagnostic.kind === "clustering"
            ? "Cluster index"
            : "Predicted",
        labels,
      });
      if (data.actual && !isClass)
        plots.push({
          title: `${feature.name} vs. residuals`,
          x: feature.values,
          y: data.actual.map((value, index) => value - data.predicted[index]),
          xLabel: feature.name,
          yLabel: "Actual − predicted",
        });
      if (data.actual && isClass)
        plots.push({
          title: `${feature.name} vs. errors`,
          x: feature.values,
          y: data.actual.map((value, index) =>
            Number(value !== data.predicted[index]),
          ),
          xLabel: feature.name,
          yLabel: "Misclassified (1 = yes)",
          labels,
        });
    }
  } else if (data.projection) {
    const { x, y, components } = data.projection;
    const base = {
      x,
      y,
      xLabel: "Principal component 1",
      yLabel:
        components === 2 ? "Principal component 2" : "Baseline (one component)",
    };
    if (data.actual)
      plots.push({
        ...base,
        title: "Class projection · actual",
        labels: data.actual,
      });
    plots.push({
      ...base,
      title: "Class projection · predicted",
      labels: data.predicted,
    });
    if (data.actual)
      plots.push({
        ...base,
        title: "Class projection · errors",
        labels: data.actual.map((value, index) =>
          Number(value !== data.predicted[index]),
        ),
      });
  }
  const page = Math.min(
    offset,
    Math.max(0, Math.ceil(plots.length / 6) - 1) * 6,
  );
  return (
    <>
      <div className="ml-scatter-controls">
        <label>
          Scatter view
          <select
            value={view}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (
                next === "pairs" ||
                next === "outcomes" ||
                next === "projection"
              ) {
                setView(next);
                setOffset(0);
              }
            }}
          >
            <option value="pairs" disabled={data.features.length < 2}>
              Feature pairs
            </option>
            <option value="outcomes" disabled={!data.features.length}>
              Features vs. outcomes
            </option>
            {data.projection && (
              <option value="projection">Class projection (PCA)</option>
            )}
          </select>
        </label>
        <p className="ml-muted">
          {data.predicted.length.toLocaleString()} of{" "}
          {testRows.toLocaleString()} test rows · up to six numeric predictors.
          Points with missing coordinates are omitted.
        </p>
      </div>
      {plots.length === 0 && (
        <p className="ml-muted ml-plot-note">
          No numeric predictors are available for this scatter view.
        </p>
      )}
      {plots.slice(page, page + 6).map((plot) => {
        const rows = plot.x.flatMap((x, index) =>
          x !== null && plot.y[index] !== null && Number.isFinite(plot.y[index])
            ? [{ x, y: plot.y[index]!, index }]
            : [],
        );
        return rows.length ? (
          <Scatter
            key={plot.title}
            title={plot.title}
            x={rows.map(({ x }) => x)}
            y={rows.map(({ y }) => y)}
            xLabel={plot.xLabel}
            yLabel={plot.yLabel}
            labels={plot.labels && rows.map(({ index }) => plot.labels![index])}
            pointLabels={rows.map(({ index }) => pointLabels[index])}
          />
        ) : (
          <p className="ml-muted" key={plot.title}>
            {plot.title} · No complete coordinate pairs.
          </p>
        );
      })}
      {plots.length > 6 && (
        <div className="ml-plot-note">
          <Pager
            label="Scatter plots"
            offset={page}
            size={6}
            total={plots.length}
            onPage={setOffset}
          />
        </div>
      )}
      {isClass && (
        <ul className="ml-class-legend ml-plot-note" aria-label="Class colors">
          {outcomeLabels.map((label, index) => (
            <li key={index}>
              <span
                style={{ background: colors[index % colors.length] }}
                aria-hidden="true"
              />
              {index} · {label}
            </li>
          ))}
          <li>Error projection: purple = correct, green = misclassified.</li>
        </ul>
      )}
      {diagnostic.kind === "clustering" && (
        <p className="ml-muted ml-plot-note">
          Colors follow predicted clusters. Cluster index 0 corresponds to
          Cluster 1.
        </p>
      )}
    </>
  );
}

export function MlImportancePlot({
  value,
}: {
  value: NonNullable<MlPlotData["importance"]>;
}) {
  return (
    <>
      <CountBars
        title="Feature importance"
        detail={
          value.method === "impurity"
            ? "Impurity-based importance"
            : "Mean absolute coefficients"
        }
        bars={value.features.map(({ name, value }) => ({
          label: name,
          count: value,
        }))}
      />
      <p className="ml-muted ml-plot-note">
        Top 20 encoded features.{" "}
        {value.method === "impurity"
          ? "Tree importance can favor high-cardinality features."
          : "Coefficient magnitudes depend on encoding and scaling; they are not causal effects."}
      </p>
    </>
  );
}
