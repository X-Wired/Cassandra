import {
  defaultReadOptions,
  type ColumnComparison,
  type ComparisonReport,
  type ExactColumn,
} from "../shared/native/types";
import { makeProfile } from "./fixtures";

const exact = (
  name: string,
  extra: Partial<ExactColumn> = {},
): ExactColumn => ({
  name,
  data_type: "Int64",
  non_null_count: 4,
  finite_count: 4,
  non_finite_count: 0,
  null_count: 0,
  min: 10,
  max: 40,
  mean: 20,
  std: 12,
  ...extra,
});
const column = (name: string): ColumnComparison => ({
  name,
  left: exact(name),
  right: exact(name),
  sampled_left_unique: 3,
  sampled_right_unique: 3,
  numeric: null,
  categorical: null,
});

export function makeComparison(): ComparisonReport {
  const amount = column("amount");
  amount.right = exact("amount", { null_count: 1, mean: 25, max: 50 });
  amount.numeric = {
    ks_distance: 0.25,
    edges: [0, 10, 20, 30],
    left_counts: [1, 2, 1],
    right_counts: [0, 2, 2],
  };
  const status = column("status");
  status.left = exact("status", {
    data_type: "String",
    mean: null,
    min: null,
    max: null,
  });
  status.right = { ...status.left };
  status.categorical = {
    categories: ["Other", "A", "B", "C", "D", "E", "Other"],
    left_counts: [1, 1, 0, 1, 0, 0, 1],
    right_counts: [0, 1, 1, 0, 1, 0, 2],
    other_index: 6,
  };
  const legacy = column("legacy");
  legacy.right = null;
  const region = column("region");
  region.left = null;
  const code = column("code");
  code.right = exact("code", { data_type: "String" });
  return {
    schema_version: 1,
    left_source: {
      kind: "source",
      path: "D:/reference.csv",
      read_options: defaultReadOptions(),
    },
    right_source: {
      kind: "source",
      path: "D:/current.csv",
      read_options: defaultReadOptions(),
    },
    left_rows: 4,
    right_rows: 5,
    left_sampling: {
      ...makeProfile().sampling,
      sampled_rows: 4,
      total_rows: 4,
    },
    right_sampling: {
      ...makeProfile().sampling,
      sampled_rows: 5,
      total_rows: 5,
    },
    schema_drift: {
      is_drifted: true,
      missing_columns: ["legacy"],
      unexpected_columns: ["region"],
      type_mismatches: [["code", "Int64", "String"]],
    },
    columns: [amount, status, legacy, region, code],
    warnings: [
      "Distributions describe bounded samples. No significance threshold is applied.",
    ],
  };
}
