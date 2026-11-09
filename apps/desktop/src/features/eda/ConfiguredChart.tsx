import { useCallback, useEffect, useState } from "react";
import { native } from "../../shared/native/commands";
import {
  decode,
  errorMessage,
  isChartPlot,
  isPlotDensity,
  isPlotRelationship,
} from "../../shared/native/decode";
import { useJobs } from "../../shared/jobs/useJobs";
import {
  defaultOptions,
  type CatalogDataset,
  type CatalogEntry,
  type ChartKind,
  type ChartRequest,
  type ExecutionOptions,
  type PlotCoverage,
  type PlotScatter,
  type PlotDensity,
  type RelationshipKind,
} from "../../shared/native/types";
import { EdaEmpty, EdaPager } from "./EdaCard";
import {
  CategoryPlot,
  CorrelationMatrices,
  MissingnessPlot,
  NumericDistributionPlot,
  ParallelPlot,
  ScatterPlot,
} from "./ExplorationCharts";
import { ScatterMatrix } from "./EdaCharts";
import { FullDensityPlot } from "./FullDensityPlot";
import { PLOT_COLORS } from "./exploration";
import {
  chartIssues,
  chartSummary,
  isSeriesView,
  featureGroups,
  type ChartConfig,
  type ChartSeriesConfig,
} from "./chartConfig";

export type ChartContext = {
  sources: CatalogEntry[];
  options: ExecutionOptions;
};
type ImageRequest =
  | { type: "chart"; request: ChartRequest }
  | {
      type: "relationship";
      sources: CatalogEntry[];
      options: ExecutionOptions;
      kind: RelationshipKind;
      features: string[];
    }
  | {
      type: "density";
      sources: CatalogEntry[];
      options: ExecutionOptions;
      x: string;
      y: string;
    };

function NativeChart({
  request,
  label,
  datasets,
}: {
  request: ImageRequest;
  label: string;
  datasets: CatalogDataset[];
}) {
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<
    | { key: string; status: "ready"; image: PlotScatter }
    | { key: string; status: "density"; report: PlotDensity }
    | { key: string; status: "error"; message: string }
  >({ key: "", status: "error", message: "" });
  const onError = useCallback(() => undefined, []);
  const { run, supersede } = useJobs(onError);
  const json = JSON.stringify(request),
    key = `${json}:${retry}`;
  useEffect(() => {
    let active = true;
    let jobId: string | undefined;
    const current: ImageRequest = JSON.parse(json);
    void run(
      "configured_chart",
      () =>
        current.type === "chart"
          ? native.plotChart(current.request)
          : current.type === "relationship"
            ? native.plotRelationship(
                current.sources,
                current.options,
                current.kind,
                current.features,
              )
            : native.plotDensity(
                current.sources,
                current.options,
                current.x,
                current.y,
              ),
      (job) => {
        if (!active) return;
        try {
          const expectedKind =
            current.type === "chart"
              ? "plot_chart"
              : current.type === "relationship"
                ? "plot_relationship"
                : "plot_density";
          if (job.kind !== expectedKind)
            throw new Error("Unexpected chart job kind");
          if (job.status !== "succeeded")
            throw new Error(
              job.error?.message ??
                job.message ??
                "Chart rendering was cancelled",
            );
          if (current.type === "density")
            setState({
              key,
              status: "density",
              report: decode(job.result, isPlotDensity, "configured density"),
            });
          else
            setState({
              key,
              status: "ready",
              image: decode(
                job.result,
                current.type === "chart" ? isChartPlot : isPlotRelationship,
                "configured chart",
              ),
            });
        } catch (error) {
          setState({ key, status: "error", message: errorMessage(error) });
        }
      },
    ).then(
      (id) => {
        jobId = id;
        if (!active) void native.cancel(id).catch(onError);
      },
      (error) => {
        if (active)
          setState({ key, status: "error", message: errorMessage(error) });
      },
    );
    return () => {
      active = false;
      supersede("configured_chart");
      if (jobId) void native.cancel(jobId).catch(onError);
    };
  }, [json, key, run, supersede, onError]);
  if (state.key !== key) return <EdaEmpty text="Rendering configured chart…" />;
  if (state.status === "error")
    return (
      <div className="eda-configured-error">
        <p role="alert">{state.message}</p>
        <button
          className="button secondary small"
          onClick={() => setRetry((value) => value + 1)}
        >
          Retry chart
        </button>
      </div>
    );
  if (state.status === "density")
    return (
      <FullDensityPlot
        report={state.report}
        datasets={datasets}
        colors={datasets.map(
          (_, index) => PLOT_COLORS[index % PLOT_COLORS.length],
        )}
      />
    );
  return (
    <div className="eda-configured-native">
      <img
        className="eda-native-scatter"
        src={`data:image/png;base64,${state.image.png_base64}`}
        width={state.image.width}
        height={state.image.height}
        alt={label}
      />
      <div className="eda-chart-legend" aria-label="Chart series legend">
        {state.image.datasets.map((series, index) => (
          <span
            key={series.source_id}
            title={`${series.alias}: ${series.plotted_rows.toLocaleString()} marks`}
          >
            <i
              style={{
                background:
                  state.image.colors?.[index] ??
                  PLOT_COLORS[index % PLOT_COLORS.length],
              }}
            />
            {series.alias}
          </span>
        ))}
      </div>
      <small>
        {state.image.datasets
          .reduce((count, series) => count + series.plotted_rows, 0)
          .toLocaleString()}{" "}
        marks ·{" "}
        {state.image.coverage === "full"
          ? "All rows contribute"
          : "Bounded sample · up to 50,000 marks"}
      </small>
      {!!state.image.failures.length && (
        <p role="status" className="eda-chart-error">
          {state.image.failures
            .map((failure) => `${failure.alias}: ${failure.message}`)
            .join(" · ")}
        </p>
      )}
    </div>
  );
}

function remapColumns(datasets: CatalogDataset[], columns: string[]) {
  return datasets.flatMap((dataset) =>
    columns.flatMap((name) => {
      const column = dataset.columns.find((column) => column.name === name);
      if (!column) return [];
      const index = dataset.pairplot?.columns.indexOf(name) ?? -1;
      const exact = dataset.exact_columns.find(
        (column) => column.name === name,
      );
      return [
        {
          ...dataset,
          source_id: `${dataset.source_id}:${name}`,
          alias: `${dataset.alias} · ${name}`,
          columns: [{ ...column, name: "Value" }],
          exact_columns: exact ? [{ ...exact, name: "Value" }] : [],
          pairplot:
            index < 0
              ? null
              : {
                  columns: ["Value"],
                  values: dataset.pairplot!.values.map((row) => [row[index]]),
                },
        },
      ];
    }),
  );
}

function ColumnChart({
  config,
  columns,
  datasets,
  coverage,
  context,
}: {
  config: ChartConfig;
  columns: string[];
  datasets: CatalogDataset[];
  coverage: PlotCoverage;
  context: ChartContext;
}) {
  const colors = datasets.map(
    (_, index) => PLOT_COLORS[index % PLOT_COLORS.length],
  );
  if (
    ["Pairplot", "Parallel coordinates", "Sample sequence"].includes(
      config.view,
    )
  ) {
    if (coverage === "full") {
      if (!context.sources.length)
        return (
          <EdaEmpty text="The selected plot input is not available. Prepare the dataset or selection again." />
        );
      return (
        <NativeChart
          datasets={datasets}
          label={`${config.view === "Sample sequence" ? "Row sequence" : config.view} · ${columns.join(", ")} · All`}
          request={{
            type: "relationship",
            sources: context.sources,
            options: context.options,
            kind:
              config.view === "Pairplot"
                ? "pairplot"
                : config.view === "Parallel coordinates"
                  ? "parallel"
                  : "sequence",
            features: columns,
          }}
        />
      );
    }
    if (config.view === "Parallel coordinates")
      return (
        <ParallelPlot datasets={datasets} colors={colors} names={columns} />
      );
    if (config.view === "Pairplot")
      return (
        <div className="eda-plot-matrices">
          {datasets.map((dataset, index) => {
            const indices = columns.map(
              (name) => dataset.pairplot?.columns.indexOf(name) ?? -1,
            );
            return (
              <div className="eda-mini-pairplot" key={dataset.source_id}>
                <strong>{dataset.alias}</strong>
                {dataset.pairplot && indices.every((index) => index >= 0) ? (
                  <ScatterMatrix
                    compact
                    color={colors[index]}
                    profile={{
                      columns,
                      values: dataset.pairplot.values.map((row) =>
                        indices.map((index) => row[index]),
                      ),
                    }}
                  />
                ) : (
                  <EdaEmpty text="Selected columns are unavailable in this point sample." />
                )}
              </div>
            );
          })}
        </div>
      );
    const series = remapColumns(datasets, columns);
    return (
      <ScatterPlot
        datasets={series}
        colors={series.map(
          (_, index) => PLOT_COLORS[index % PLOT_COLORS.length],
        )}
        x="Value"
        y=""
        sequence
      />
    );
  }
  if (["Correlation", "Correlation matrix"].includes(config.view))
    return <CorrelationMatrices datasets={datasets} names={columns} />;
  const series = remapColumns(datasets, columns),
    seriesColors = series.map(
      (_, index) => PLOT_COLORS[index % PLOT_COLORS.length],
    );
  const plot =
    config.view === "Category frequencies" ? (
      <CategoryPlot
        datasets={series}
        colors={seriesColors}
        name="Value"
        categories={[
          ...new Set(
            series.flatMap((dataset) =>
              dataset.columns[0].value_counts.map((value) => value.value),
            ),
          ),
        ].slice(0, 12)}
      />
    ) : config.view === "Missingness" ? (
      <MissingnessPlot datasets={series} colors={seriesColors} name="Value" />
    ) : (
      <NumericDistributionPlot
        datasets={series}
        colors={seriesColors}
        name="Value"
        view={config.view}
        compare={series.length > 1}
      />
    );
  return (
    <div className="eda-configured-native">
      {plot}
      <div className="eda-chart-legend" aria-label="Chart series legend">
        {series.map((dataset, index) => (
          <span key={dataset.source_id} title={dataset.alias}>
            <i style={{ background: seriesColors[index] }} />
            {dataset.alias}
          </span>
        ))}
      </div>
    </div>
  );
}

export function ConfiguredChart({
  config,
  datasets,
  coverage,
  context,
  loading,
  loadingMessage,
  onReset,
}: {
  config: ChartConfig;
  datasets: CatalogDataset[];
  coverage: PlotCoverage;
  context?: ChartContext;
  loading: boolean;
  loadingMessage: string;
  onReset: () => void;
}) {
  const [offset, setOffset] = useState(0),
    [sourceOffset, setSourceOffset] = useState(0);
  const featureView = [
    "Pairplot",
    "Parallel coordinates",
    "Correlation",
    "Correlation matrix",
  ].includes(config.view);
  const sourceSize = featureView ? 4 : 6;
  const sourceStart = Math.min(
    sourceOffset,
    Math.max(0, Math.ceil(datasets.length / sourceSize) - 1) * sourceSize,
  );
  const visible = datasets.slice(sourceStart, sourceStart + sourceSize);
  const input: ChartContext = {
    sources:
      context?.sources.filter((source) =>
        visible.some((dataset) => dataset.source_id === source.id),
      ) ?? [],
    options: context?.options ?? defaultOptions(),
  };
  const series = config.series.filter((series) => series.visible);
  const seriesView = isSeriesView(config.view);
  const oneFeature = config.view === "Sample sequence" && coverage === "full";
  const densityView = config.view === "Scatter density";
  const size = featureView
    ? 4
    : config.layout === "panels" || oneFeature || densityView
      ? 4
      : 6;
  const total = seriesView ? series.length : config.columns.length;
  const groups = featureGroups(config.columns);
  const featurePage = Math.min(offset, Math.max(0, groups.length - 1));
  const start = Math.min(
    offset,
    Math.max(0, Math.ceil(total / size) - 1) * size,
  );
  const selectedSeries = series.slice(start, start + size),
    columns = featureView
      ? (groups[featurePage] ?? [])
      : config.columns.slice(start, start + size);
  const issues = chartIssues(config, datasets);
  const renderSeries = (items: ChartSeriesConfig[]) => {
    if (!input.sources.length)
      return (
        <EdaEmpty text="The selected plot input is not available. Prepare the dataset or selection again." />
      );
    if (config.view === "Scatter density")
      return (
        <div className="eda-configured-density">
          {items.map((series) => (
            <NativeChart
              key={series.id}
              datasets={visible}
              label={`${series.label} density`}
              request={{ type: "density", ...input, x: series.x, y: series.y }}
            />
          ))}
        </div>
      );
    const kind: ChartKind =
      config.view === "Line plot"
        ? "line"
        : config.view === "Bar chart"
          ? "bar"
          : config.view === "Bubble plot"
            ? "bubble"
            : "scatter";
    return (
      <NativeChart
        datasets={visible}
        label={`${config.view} · ${items.map((series) => series.label).join(", ")} · ${coverage === "full" ? "All" : "Sample"}`}
        request={{
          type: "chart",
          request: {
            ...input,
            kind,
            aggregation: ["line", "bar"].includes(kind)
              ? config.aggregation
              : "none",
            coverage,
            series: items.map((series) => ({
              label: series.label,
              x: series.x,
              y: series.y,
              size: kind === "bubble" ? series.size : null,
            })),
          },
        }}
      />
    );
  };
  const panels = config.layout === "panels" || oneFeature || densityView;
  return (
    <>
      <div className="eda-chart-applied">
        <span title={chartSummary(config)}>
          {chartSummary(config)} · {coverage === "full" ? "All" : "Sample"}
        </span>
        <button className="button secondary small" onClick={onReset}>
          Reset chart
        </button>
      </div>
      <div
        className={`eda-configured-plot ${panels ? "eda-chart-panels" : ""}`}
      >
        {loading ? (
          <EdaEmpty text={loadingMessage} />
        ) : issues.length ? (
          <EdaEmpty
            text={`${issues.join(" ")} Open Configure chart to update the selection.`}
          />
        ) : panels ? (
          seriesView ? (
            selectedSeries.map((series) => (
              <section key={series.id} className="eda-chart-panel">
                <h3>{series.label}</h3>
                {renderSeries([series])}
              </section>
            ))
          ) : featureView ? (
            visible.map((dataset) => (
              <section key={dataset.source_id} className="eda-chart-panel">
                <h3 title={dataset.alias}>{dataset.alias}</h3>
                <ColumnChart
                  config={config}
                  columns={columns}
                  datasets={[dataset]}
                  coverage={coverage}
                  context={{
                    ...input,
                    sources: input.sources.filter(
                      (source) => source.id === dataset.source_id,
                    ),
                  }}
                />
              </section>
            ))
          ) : (
            columns.map((name) => (
              <section key={name} className="eda-chart-panel">
                <h3 title={name}>{name}</h3>
                <ColumnChart
                  config={config}
                  columns={[name]}
                  datasets={visible}
                  coverage={coverage}
                  context={input}
                />
              </section>
            ))
          )
        ) : seriesView ? (
          renderSeries(selectedSeries)
        ) : (
          <ColumnChart
            config={config}
            columns={columns}
            datasets={visible}
            coverage={coverage}
            context={input}
          />
        )}
      </div>
      {featureView
        ? groups.length > 1 && (
            <EdaPager
              label="Chart feature groups"
              offset={featurePage}
              size={1}
              total={groups.length}
              onPage={setOffset}
            />
          )
        : total > size && (
            <EdaPager
              label={seriesView ? "Chart series" : "Chart columns"}
              offset={start}
              size={size}
              total={total}
              onPage={setOffset}
            />
          )}
      {datasets.length > sourceSize && (
        <EdaPager
          label="Chart datasets"
          offset={sourceStart}
          size={sourceSize}
          total={datasets.length}
          onPage={setSourceOffset}
        />
      )}
      <p className="eda-footnote">
        {coverage === "full"
          ? "All input rows contribute. Overlapping marks can share pixels."
          : "Sample coverage follows the current plot input. Multivariate sample views use retained aligned observations."}
        {config.aggregation !== "none" &&
        ["Line plot", "Bar chart"].includes(config.view)
          ? ` ${config.aggregation} of finite Y observations grouped by X.${coverage === "sample" ? " Aggregation precedes sampling of plotted groups." : ""}`
          : ""}
        {config.view === "Category frequencies"
          ? " Up to 12 retained top categories per chart."
          : ""}
      </p>
    </>
  );
}
