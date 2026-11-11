export type FileMenuAction =
  | "new_project"
  | "open_project"
  | "open_file"
  | "save_project"
  | "close_project"
  | "exit";
export type FileMenuState = {
  hasProject: boolean;
  hasWorkspace: boolean;
  busy: boolean;
};
export type CloseDecision = "save" | "discard" | "cancel";
export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type SourceReadOptions = {
  sheet: string | null;
  separator: string | null;
  parse_errors: "strict" | "tolerant";
};
export type ExecutionOptions = {
  mode: "auto" | "in_memory" | "chunked";
  batch_rows: number;
  temp_dir: string | null;
  row_limit: number | null;
  source_options: Record<string, SourceReadOptions>;
  source_snapshots: Record<string, string>;
  include_examples: boolean;
  contracts: Record<string, Contract>;
};
export type Fingerprint = {
  path: string;
  bytes: number;
  modified_nanos: number | null;
  modified_nanos_text?: string | null;
};
export type ValueFrequency = { value: string; count: number };
export type HistogramProfile = { edges: number[]; counts: number[] };
export type ColumnProfile = {
  name: string;
  data_type: string;
  null_count: number;
  non_finite_count: number;
  null_percent: number;
  unique_count: number | null;
  mean: number | null;
  std: number | null;
  min: number | null;
  q25: number | null;
  median: number | null;
  q75: number | null;
  max: number | null;
  skewness: number | null;
  kurtosis: number | null;
  count: number | null;
  top_value: string | null;
  top_frequency: number | null;
  value_counts: ValueFrequency[];
  histogram: HistogramProfile | null;
};
export type DataPreview = {
  dataset_id: string;
  row_count: number;
  column_names: string[];
  rows: string[][];
  offset: number;
  total_rows: number;
  total_columns: number;
};
export type DatasetSelection = {
  dataset_id: string;
  rows: number[] | null;
  row_range?: { start: number; end: number };
  columns: string[];
};
export type SelectionDestination = "source" | "sample";
export type CorrelationProfile = {
  columns: string[];
  values: number[][];
  defined: boolean[][];
  pair_counts: number[][];
};
export type DatasetSummary = {
  dataset_id: string;
  path: string;
  row_count: number;
  column_count: number;
  duplicate_rows: number;
  columns: ColumnProfile[];
  missingness: {
    columns: string[];
    sampled_rows: boolean[][];
    total_missing_cells: number;
  };
  correlation: CorrelationProfile | null;
  pairplot: { columns: string[]; values: (number | null)[][] } | null;
  preview: DataPreview;
};
export type ExactColumn = {
  name: string;
  data_type: string;
  non_null_count: number;
  finite_count: number;
  non_finite_count: number;
  null_count: number;
  min: number | null;
  max: number | null;
  mean: number | null;
  std: number | null;
};
export type Sampling = {
  seed: number;
  sampled_rows: number;
  total_rows: number;
  max_rows: number;
  max_bytes: number;
};
export type DatasetProfile = {
  schema_version: number;
  dataset_id: string;
  path: string;
  row_count: number;
  column_count: number;
  exact_columns: ExactColumn[];
  sample_profile: DatasetSummary;
  sampling: Sampling;
  preview: DataPreview;
};
export type CatalogDataset = {
  coverage: PlotCoverage;
  source_id: string;
  alias: string;
  path: string;
  row_count: number;
  column_count: number;
  exact_columns: ExactColumn[];
  columns: ColumnProfile[];
  correlation: CorrelationProfile | null;
  pairplot: DatasetSummary["pairplot"];
  sampling: Sampling;
};
export type CatalogExploration = {
  datasets: CatalogDataset[];
  failures: { source_id: string; alias: string; message: string }[];
};
export type PlotCoverage = "sample" | "full";
export type PlotInput = "dataset" | "selection";
export type RelationshipKind =
  "scatter" | "bubble" | "pairplot" | "parallel" | "sequence";
export type PlotRelationship = PlotScatter & {
  kind: RelationshipKind;
  features: string[];
};
export type PlotScatter = {
  colors?: string[];
  x: string;
  y: string;
  coverage: PlotCoverage;
  png_base64: string;
  width: number;
  height: number;
  datasets: {
    source_id: string;
    alias: string;
    total_rows: number;
    paired_rows: number;
    plotted_rows: number;
  }[];
  failures: CatalogExploration["failures"];
};
export type ChartKind = "scatter" | "line" | "bar" | "bubble";
export type ChartAggregation =
  "none" | "sum" | "mean" | "min" | "max" | "count";
export type ChartSeries = {
  label: string;
  x: string;
  y: string;
  size: string | null;
};
export type ChartRequest = {
  sources: CatalogEntry[];
  series: ChartSeries[];
  kind: ChartKind;
  aggregation: ChartAggregation;
  coverage: PlotCoverage;
  options: ExecutionOptions;
};
export type DensityGrid = {
  source_id: string;
  alias: string;
  x_edges: number[];
  y_edges: number[];
  counts: number[][];
  paired_rows: number;
  total_rows: number;
};
export type PlotDensity = {
  x: string;
  y: string;
  grids: DensityGrid[];
  failures: CatalogExploration["failures"];
};
export type TableInput = {
  name: string;
  path: string;
  read_options?: SourceReadOptions | null;
};
export type PipelineOp =
  | { action: "filter"; column: string; op: string; value: Json }
  | { action: "cast"; column: string; to: string }
  | { action: "derive"; column: string; expression: string }
  | { action: "impute"; column: string; strategy: string; value?: Json }
  | { action: "winsorize"; column: string; lower?: number; upper?: number }
  | { action: "drop_nulls" | "drop_duplicates"; columns?: string[] }
  | { action: "filter_not_null"; column: string }
  | { action: "limit"; n: number };
export type PipelineConfig = {
  name: string;
  sources: TableInput[];
  joins: {
    left: string;
    right: string;
    on: string[];
    how: "inner" | "left" | "full";
  }[];
  transformations: PipelineOp[];
  sink: { path: string; compression: string; partition_by: string[] };
  quality?: { contract: string; mode: "enforce" | "report" } | null;
  outputs?: PipelineOutput[];
};
export type PipelineOutput = PipelineConfig["sink"] & {
  name: string;
  from_step?: number | null;
  transformations: PipelineOp[];
  quality?: PipelineConfig["quality"];
};
export type PipelineOutputResult = {
  name: string;
  output_path: string;
  rows: number;
  published: boolean;
  quality: QualityReport | null;
};
export type Rule =
  | { type: "not_null" | "unique"; column: string }
  | {
      type: "min_value" | "max_value" | "null_ratio_max";
      column: string;
      value: number;
    }
  | { type: "regex"; column: string; pattern: string }
  | { type: "allowed_set"; column: string; values: Json[] }
  | { type: "row_count"; min?: number | null; max?: number | null };
export type Contract = { schema: Record<string, string>; rules: Rule[] };
export type SchemaDrift = {
  is_drifted: boolean;
  missing_columns: string[];
  unexpected_columns: string[];
  type_mismatches: [string, string, string][];
};
export type RuleResult = {
  rule: string;
  column: string;
  passed: boolean;
  violation_count: number;
  details: string;
  examples?: { row_index: number; values: string[] }[];
};
export type QualityReport = {
  all_passed: boolean;
  total_rules: number;
  passed_rules: number;
  failed_rules: number;
  results: RuleResult[];
  schema_drift: SchemaDrift | null;
  example_columns?: string[];
};
export type Workflow =
  | { kind: "open_dataset"; path: string }
  | {
      kind: "eda";
      path: string;
      report_path: string | null;
      interactive_report_path: string | null;
      plots_directory: string | null;
    }
  | {
      kind: "query";
      request: {
        query: string;
        tables: TableInput[];
        output_path: string | null;
      };
    }
  | {
      kind: "validation";
      dataset_path: string;
      rules_path: string;
      strict: boolean;
    }
  | { kind: "pipeline"; config: PipelineConfig }
  | {
      kind: "conversion";
      request: {
        input: string;
        output: string;
        target: string;
        compression: string;
        partition_by: string[];
      };
    };
export type WorkflowRequest = Workflow & { options: ExecutionOptions };
export type ExecutionPlan = {
  sources: Fingerprint[];
  input_bytes: number;
  estimated_expanded_bytes: number;
  resolved_mode: ExecutionOptions["mode"];
  batch_rows: number;
  global_operations: string[];
  additional_passes: number;
  uses_temporary_files: boolean;
  warnings: string[];
};
export type RunReport = {
  schema_version: number;
  run_id: string;
  workflow: string;
  cassandra_version: string;
  polars_version: string;
  started_unix_ms: number;
  duration_ms: number;
  status: string;
  options: ExecutionOptions;
  configuration: Workflow;
  plan: ExecutionPlan;
  outputs: string[];
  rows_written: number | null;
  stages: { name: string; duration_ms: number }[];
  warnings: string[];
  error: { code: string; message: string } | null;
  quality: QualityReport | null;
  peak_workspace_bytes: number;
  external_sort_runs: number;
  external_sort_bytes: number;
  sampling: Sampling | null;
  result_rows: number | null;
  result_schema: [string, string][];
};
export type WorkflowPayload =
  | { kind: "profile"; profile: DatasetProfile }
  | { kind: "query"; preview: DataPreview; output_path: string | null }
  | {
      kind: "validation";
      validation: { report: QualityReport; strict: boolean; failed: boolean };
    }
  | {
      kind: "pipeline";
      profile: DatasetProfile;
      output_path: string;
      quality: QualityReport | null;
      outputs?: PipelineOutputResult[];
    }
  | {
      kind: "conversion";
      files_converted: number;
      output_path: string;
      rows_written: number;
    };
export type WorkflowResponse = {
  schema_version: number;
  run_id: string;
  failed: boolean;
  result: WorkflowPayload | null;
  run: RunReport;
};
export type JobStatus =
  "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type JobUpdate = {
  jobId: string;
  kind: string;
  title: string;
  status: JobStatus;
  stage: string;
  message?: string | null;
  error?: { code: string; message: string; recoverable: boolean } | null;
  result?: unknown;
};
export type Capabilities = {
  schema_version: number;
  large_file_bytes: number;
  default_batch_rows: number;
  modes: string[];
  incremental_formats: string[];
  limits: {
    memory_bytes: number;
    temp_bytes: number;
    max_jobs: number;
    max_queued_jobs: number;
  };
  cancellation: string;
};
export type SourceMetadata = {
  path: string;
  fingerprint: Fingerprint;
  sheets: string[];
  columns: [string, string][];
  preview: DataPreview;
  read_options: SourceReadOptions;
};
export type CatalogEntry = {
  id: string;
  alias: string;
  path: string;
  read_options: SourceReadOptions;
  fingerprint: Fingerprint | null;
  database?: DatabaseOrigin;
};
export type DatabaseConnection =
  | {
      engine: "postgres";
      host: string;
      port: number;
      initial_database: string;
      user: string;
      tls: boolean;
      ca_path: string | null;
    }
  | { engine: "sqlite"; path: string };
export type DatabaseTable = { database: string; schema: string; table: string };
export type DatabaseOrigin = {
  connection: DatabaseConnection;
  table: DatabaseTable;
  connected: boolean;
};
export type DatabaseDiscovery = {
  databases: string[];
  tables: DatabaseTable[];
  warnings: string[];
};
export type DatabaseImport = { entries: CatalogEntry[]; warnings: string[] };
export type DatabaseRefresh = { fingerprint: Fingerprint; warnings: string[] };
export type SqlDocument = { id: string; path: string };
export type SchemaTable = {
  id: string;
  name: string;
  primary_key: string[];
  columns: { name: string; data_type: string; nullable: boolean }[];
};
export type SchemaGraph = {
  tables: SchemaTable[];
  foreign_keys: {
    source: string;
    columns: string[];
    target: string;
    referenced_columns: string[];
    resolved: boolean;
  }[];
  warnings: string[];
};
export type StorageMode = "references" | "snapshots";
export type Preferences = { storage_mode: StorageMode };
export type ProjectEdaSettings = {
  report_format: "interactive" | "static";
  report_directory: string | null;
  plots_directory: string | null;
};
export type ProjectRun = {
  run: RunReport;
  profile: DatasetProfile | null;
  sample_file: string | null;
  sources: { original: Fingerprint; snapshot: string; sha256: string }[];
};
export type QueryHistoryEntry = {
  id: string;
  query: string;
  tables: string[];
  executed_at: string;
  status: "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  job_id: string | null;
  duration_ms: number | null;
  error: string | null;
};
export type ProjectManifest = {
  schema_version: number;
  name: string;
  storage_mode: StorageMode | null;
  catalog: CatalogEntry[];
  sql_documents?: SqlDocument[];
  queries: { name: string; query: string; tables: string[] }[];
  pipelines: PipelineConfig[];
  contracts: Contract[];
  options: ExecutionOptions;
  history: ProjectRun[];
  workspace?: {
    query: string;
    query_history?: QueryHistoryEntry[];
    tables: string[];
    pipeline: PipelineConfig | null;
    contract: Contract | null;
    contract_path: string | null;
    eda?: ProjectEdaSettings | null;
  } | null;
};
export type OpenProject = {
  project: ProjectManifest;
  sources: {
    id: string;
    status: "available" | "changed" | "missing";
    last_read_ms?: number;
  }[];
};
export type ComparisonInput =
  | { kind: "source"; path: string; read_options: SourceReadOptions }
  | { kind: "saved_run"; project: string; run_id: string };
export type ComparisonRequest = {
  left: ComparisonInput;
  right: ComparisonInput;
  options: ExecutionOptions;
};
export type ColumnComparison = {
  name: string;
  left: ExactColumn | null;
  right: ExactColumn | null;
  sampled_left_unique: number | null;
  sampled_right_unique: number | null;
  numeric: {
    ks_distance: number | null;
    edges: number[];
    left_counts: number[];
    right_counts: number[];
  } | null;
  categorical: {
    categories: string[];
    left_counts: number[];
    right_counts: number[];
    other_index: number;
  } | null;
};
export type ComparisonReport = {
  schema_version: number;
  left_source: ComparisonInput;
  right_source: ComparisonInput;
  left_rows: number;
  right_rows: number;
  schema_drift: SchemaDrift;
  columns: ColumnComparison[];
  left_sampling: Sampling;
  right_sampling: Sampling;
  warnings: string[];
};
export const defaultReadOptions = (): SourceReadOptions => ({
  sheet: null,
  separator: null,
  parse_errors: "strict",
});
export const defaultOptions = (): ExecutionOptions => ({
  mode: "auto",
  batch_rows: 65536,
  temp_dir: null,
  row_limit: null,
  source_options: {},
  source_snapshots: {},
  include_examples: true,
  contracts: {},
});
export const defaultPipeline = (): PipelineConfig => ({
  name: "new-pipeline",
  sources: [],
  joins: [],
  transformations: [],
  sink: { path: "", compression: "uncompressed", partition_by: [] },
});
