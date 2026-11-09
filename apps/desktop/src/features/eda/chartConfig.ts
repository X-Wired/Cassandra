import type {
  CatalogDataset,
  ChartAggregation,
  ChartSeries,
} from "../../shared/native/types";
import { availableColumns, numericType } from "./exploration";

export const DISTRIBUTION_VIEWS = [
  "Histogram",
  "Scatter plot",
  "Line plot",
  "Bar chart",
  "Density (binned)",
  "Cumulative distribution",
  "Box plot",
  "Violin (binned)",
  "Quantile profile",
  "Category frequencies",
  "Missingness",
];
export const RELATIONSHIP_VIEWS = [
  "Correlation",
  "Correlation matrix",
  "Scatter plot",
  "Line plot",
  "Bar chart",
  "Scatter density",
  "Bubble plot",
  "Pairplot",
  "Parallel coordinates",
  "Sample sequence",
];
export type ChartSeriesConfig = ChartSeries & { id: number; visible: boolean };
export type ChartConfig = {
  view: string;
  layout: "overlay" | "panels";
  sharedX: boolean;
  aggregation: ChartAggregation;
  columns: string[];
  series: ChartSeriesConfig[];
};
export const isSeriesView = (view: string) =>
  [
    "Scatter plot",
    "Line plot",
    "Bar chart",
    "Bubble plot",
    "Scatter density",
  ].includes(view);
export function featureGroups(columns: string[]): string[][] {
  const groups: string[][] = [];
  for (let index = 0; index < columns.length; index += 4)
    groups.push(columns.slice(index, index + 4));
  if (groups.length > 1 && groups[groups.length - 1].length === 1) {
    const previous = groups[groups.length - 2];
    groups[groups.length - 1].unshift(previous[previous.length - 1]);
    previous.pop();
  }
  return groups;
}
export function chartColumns(datasets: CatalogDataset[], view: string) {
  return availableColumns(datasets, (dataset) =>
    dataset.columns
      .filter(
        (column) =>
          ["Category frequencies", "Missingness"].includes(view) ||
          numericType(column.data_type),
      )
      .map((column) => column.name),
  );
}
export function initialChartConfig(
  datasets: CatalogDataset[],
  view: string,
  x?: string,
  y?: string,
): ChartConfig {
  const columns = chartColumns(datasets, view);
  const first = columns.includes(x ?? "") ? x! : (columns[0] ?? "");
  const second = columns.includes(y ?? "")
    ? y!
    : (columns.find((column) => column !== first) ?? first);
  return {
    view,
    layout: "overlay",
    sharedX: true,
    aggregation: "none",
    columns: RELATIONSHIP_VIEWS.includes(view)
      ? columns.slice(0, 4)
      : first
        ? [first]
        : [],
    series: [
      {
        id: 1,
        label: second || "Series 1",
        x: first,
        y: second,
        size:
          columns.find((column) => column !== first && column !== second) ??
          null,
        visible: true,
      },
    ],
  };
}
export function chartIssues(
  config: ChartConfig,
  datasets: CatalogDataset[],
): string[] {
  const columns = chartColumns(datasets, config.view);
  if (isSeriesView(config.view)) {
    const series = config.series.filter((series) => series.visible);
    if (!series.length) return ["Show at least one series."];
    if (
      series.some(
        (series) =>
          !series.label.trim() ||
          series.label.length > 100 ||
          !columns.includes(series.x) ||
          !columns.includes(series.y) ||
          (config.view === "Bubble plot" &&
            (!series.size || !columns.includes(series.size))),
      )
    )
      return ["Each visible series needs a label and compatible axis columns."];
    return [];
  }
  if (
    !config.columns.length ||
    config.columns.some((column) => !columns.includes(column))
  )
    return ["Select compatible columns for this chart."];
  if (
    [
      "Pairplot",
      "Parallel coordinates",
      "Correlation",
      "Correlation matrix",
    ].includes(config.view) &&
    config.columns.length < 2
  )
    return ["Select at least two numeric columns."];
  return [];
}
export function chartSummary(config: ChartConfig) {
  const series = config.series.filter((series) => series.visible);
  return `${config.view} · ${isSeriesView(config.view) ? `${series.length} series · ${config.sharedX ? `${series[0]?.x ?? "X"} → ${series.map((series) => series.y).join(", ")}` : series.map((series) => `${series.x} → ${series.y}`).join("; ")}` : config.columns.join(", ")} · ${config.layout === "panels" ? "Panels" : "Overlay"}`;
}
