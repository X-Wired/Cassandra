import type {
  Contract,
  QualityReport,
  SourceMetadata,
} from "../shared/native/types";
import { defaultReadOptions } from "../shared/native/types";
import type { QualityRun } from "../features/quality/qualityModel";
export const makeQualityContract = (): Contract => ({
  schema: { order_id: "int64" },
  rules: [
    { type: "not_null", column: "customer_id" },
    { type: "min_value", column: "amount", value: 0 },
  ],
});
export const makeQualitySource = (path = "D:/sales.csv"): SourceMetadata => ({
  path,
  fingerprint: { path, bytes: 100, modified_nanos: null },
  sheets: [],
  columns: [
    ["order_id", "Int64"],
    ["customer_id", "String"],
    ["amount", "Float64"],
  ],
  read_options: defaultReadOptions(),
  preview: {
    dataset_id: "inspection",
    row_count: 3,
    column_names: ["order_id", "customer_id", "amount"],
    rows: [
      ["1001", "C1", "10"],
      ["1002", "null", "20"],
      ["1003", "C3", "30"],
    ],
    offset: 0,
    total_rows: 3,
    total_columns: 3,
  },
});
export const makeQualityReport = (): QualityReport => ({
  all_passed: false,
  total_rules: 2,
  passed_rules: 1,
  failed_rules: 1,
  results: [
    {
      rule: "not_null",
      column: "customer_id",
      passed: false,
      violation_count: 1,
      details: "null value found",
      examples: [{ row_index: 1, values: ["1002", "null", "20"] }],
    },
    {
      rule: "min_value",
      column: "amount",
      passed: true,
      violation_count: 0,
      details: "values below 0",
      examples: [],
    },
  ],
  schema_drift: {
    is_drifted: false,
    missing_columns: [],
    unexpected_columns: [],
    type_mismatches: [],
  },
  example_columns: ["order_id", "customer_id", "amount"],
});
export const makeQualityRun = (): QualityRun => ({
  dataPath: "D:/sales.csv",
  path: "D:/contract.yaml",
  contract: makeQualityContract(),
  strict: true,
  readOptions: defaultReadOptions(),
  rowLimit: null,
  report: makeQualityReport(),
  runId: "quality-run",
});
