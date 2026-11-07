import type { ColumnProfile } from "../shared/native/types";
import { makeProfile } from "./fixtures";

export function makeEdaProfile() {
  const profile = makeProfile();
  const names = [
    "revenue",
    "quantity",
    "discount",
    "tax",
    "profit",
    "shipping",
    "rating",
    "returns",
    "cost",
  ];
  profile.path = "D:/datasets/sales.csv";
  profile.row_count = 120000;
  profile.column_count = names.length;
  profile.sampling.sampled_rows = 50000;
  profile.sampling.total_rows = profile.row_count;
  profile.exact_columns = names.map((name) => ({
    name,
    data_type: "Float64",
    non_null_count: 119880,
    null_count: 120,
    non_finite_count: 2,
    finite_count: 119878,
    mean: 42,
    std: 12.5,
    min: 1,
    max: 100,
  }));
  profile.sample_profile = {
    ...profile.sample_profile,
    path: `${profile.path} [sample only]`,
    row_count: 50000,
    column_count: names.length,
    duplicate_rows: 125,
    columns: names.map((name): ColumnProfile => ({
      name,
      data_type: "Float64",
      null_count: 30,
      non_finite_count: 1,
      null_percent: 0.06,
      unique_count: null,
      mean: 10,
      std: 3.5,
      min: 1,
      max: 100,
      q25: 20,
      median: 45,
      q75: 70,
      skewness: 0.15,
      kurtosis: -1.2,
      count: 49969,
      top_value: null,
      top_frequency: null,
      value_counts: [],
      histogram: {
        edges: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
        counts: [300, 800, 1300, 3500, 9000, 13000, 10000, 7000, 3500, 1569],
      },
    })),
    missingness: {
      columns: names,
      sampled_rows: Array.from({ length: 64 }, (_, row) =>
        names.map((_, column) => (row + column) % 17 === 0),
      ),
      total_missing_cells: 270,
    },
    correlation: {
      columns: names,
      values: names.map((_, row) =>
        names.map((_, column) => (row === column ? 1 : 0.8)),
      ),
      defined: names.map(() => names.map(() => true)),
      pair_counts: names.map(() => names.map(() => 49938)),
    },
    pairplot: {
      columns: names.slice(0, 4),
      values: Array.from({ length: 150 }, (_, row) => [
        row,
        row * 2 + (row % 7),
        row / 3,
        row * 1.5,
      ]),
    },
  };
  profile.preview = {
    dataset_id: profile.dataset_id,
    row_count: 10,
    column_names: names,
    rows: Array.from({ length: 10 }, (_, row) =>
      names.map((name) => `${name}-${row + 1}`),
    ),
    offset: 0,
    total_rows: 120000,
    total_columns: names.length,
  };
  return profile;
}
