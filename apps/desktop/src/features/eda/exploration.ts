import type {
  CatalogDataset,
  CatalogExploration,
  DatasetProfile,
  PlotDensity,
  PlotScatter,
  PlotRelationship,
} from "../../shared/native/types";

export type CatalogExplorationState =
  | { status: "idle" | "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; report: CatalogExploration; signature: string };
export type PlotDensityState =
  | { status: "idle" }
  | { status: "loading"; x: string; y: string }
  | { status: "ready"; report: PlotDensity; signature: string }
  | { status: "error"; message: string };

export const ALL_DATASETS = "__all__";
export type PlotRelationshipState =
  | { status: "idle" }
  | { status: "loading"; key: string }
  | {
      status: "ready";
      key: string;
      signature: string;
      report: PlotRelationship;
    }
  | { status: "error"; key: string; message: string };
export type PlotScatterState =
  | { status: "idle" }
  | { status: "loading"; key: string }
  | { status: "ready"; key: string; signature: string; report: PlotScatter }
  | { status: "error"; key: string; message: string };
export const scatterKey = (
  x: string,
  y: string,
  coverage: PlotScatter["coverage"],
  sourceIds: string[],
) => JSON.stringify({ x, y, coverage, sourceIds });
export const PLOT_COLORS = [
  "#a18afa",
  "#59c9ed",
  "#72d4ad",
  "#edaf69",
  "#e790b9",
  "#b8c86b",
];
export const numericType = (type: string) =>
  /^(U?Int\d+|Float\d+|Decimal.*)$/.test(type);
export function asPlotDataset(
  profile: DatasetProfile,
  alias: string,
  sourceId = profile.dataset_id,
): CatalogDataset {
  return {
    coverage: "sample",
    source_id: sourceId,
    alias,
    path: profile.path,
    row_count: profile.row_count,
    column_count: profile.column_count,
    exact_columns: profile.exact_columns,
    columns: profile.sample_profile.columns,
    correlation: profile.sample_profile.correlation,
    pairplot: profile.sample_profile.pairplot,
    sampling: profile.sampling,
  };
}
export function availableColumns(
  datasets: CatalogDataset[],
  names: (dataset: CatalogDataset) => string[],
) {
  const lists = datasets.map(names);
  const union = [...new Set(lists.flat())];
  const common = union.filter((name) =>
    lists.every((list) => list.includes(name)),
  );
  return [...common, ...union.filter((name) => !common.includes(name))];
}
export function finiteDomain(values: number[]): [number, number] {
  const finite = values.filter(Number.isFinite);
  if (!finite.length) return [0, 1];
  let low = finite[0],
    high = low;
  for (const value of finite) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (low === high) {
    const pad = Math.abs(low) * 0.05 || 1;
    return [low - pad, high + pad];
  }
  return [low, high];
}
export const plotNumber = (value: number) =>
  Math.abs(value) >= 10000 || (Math.abs(value) > 0 && Math.abs(value) < 0.01)
    ? value.toExponential(1)
    : Number(value.toPrecision(4)).toLocaleString();
