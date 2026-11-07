import type {
  ColumnComparison,
  ComparisonInput,
  ComparisonReport,
} from "../../shared/native/types";

export function inputKey(input: ComparisonInput | null): string {
  if (!input) return "";
  return JSON.stringify(
    input.kind === "source"
      ? [
          input.kind,
          input.path,
          input.read_options.sheet,
          input.read_options.separator,
          input.read_options.parse_errors,
        ]
      : [input.kind, input.project, input.run_id],
  );
}

export const inputPath = (input: ComparisonInput) =>
  input.kind === "source" ? input.path : `${input.project} / ${input.run_id}`;
export const inputName = (input: ComparisonInput) =>
  input.kind === "source"
    ? input.path.split(/[\\/]/).pop() || input.path
    : `Saved run · ${input.run_id}`;
export const number = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value)
    ? "N/A"
    : value.toLocaleString(undefined, { maximumSignificantDigits: 6 });
export const pair = (
  left: number | null | undefined,
  right: number | null | undefined,
) => `${number(left)} → ${number(right)}`;

export function columnChange(column: ColumnComparison) {
  if (!column.left) return "Added";
  if (!column.right) return "Removed";
  if (column.left.data_type !== column.right.data_type) return "Type changed";
  const metrics = [
    "null_count",
    "non_null_count",
    "finite_count",
    "non_finite_count",
    "mean",
    "min",
    "max",
    "std",
  ] as const;
  if (metrics.some((key) => column.left?.[key] !== column.right?.[key]))
    return "Metrics changed";
  if (
    column.sampled_left_unique !== column.sampled_right_unique ||
    (column.numeric?.ks_distance ?? 0) > 0 ||
    column.categorical?.left_counts.some(
      (count, index) => count !== column.categorical?.right_counts[index],
    )
  )
    return "Sample differs";
  return "No observed change";
}

export function schemaRows(report: ComparisonReport) {
  const columns = new Map(
    report.columns.map((column) => [column.name, column]),
  );
  return [
    ...report.schema_drift.missing_columns.map((name) => ({
      name,
      change: "Removed",
      left: columns.get(name)?.left?.data_type ?? "Present",
      right: "—",
    })),
    ...report.schema_drift.unexpected_columns.map((name) => ({
      name,
      change: "Added",
      left: "—",
      right: columns.get(name)?.right?.data_type ?? "Present",
    })),
    ...report.schema_drift.type_mismatches.map(([name, left, right]) => ({
      name,
      change: "Type changed",
      left,
      right,
    })),
  ];
}
