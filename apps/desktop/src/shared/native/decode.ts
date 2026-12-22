import type * as T from "./types";
import type * as Ml from "./mlTypes";
import { isMlAlgorithm, isMlModel } from "./mlModels.ts";
export const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string";
const num = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const bool = (v: unknown): v is boolean => typeof v === "boolean";
const nullable = (guard: (v: unknown) => boolean) => (v: unknown) =>
  v === null || guard(v);
const optional = (guard: (v: unknown) => boolean) => (v: unknown) =>
  v === undefined || guard(v);
const array = (guard: (v: unknown) => boolean) => (v: unknown) =>
  Array.isArray(v) && v.every(guard);
const strings = array(str),
  numbers = array(num);
const map = (guard: (v: unknown) => boolean) => (v: unknown) =>
  record(v) && Object.values(v).every(guard);
const fields = (v: unknown, shape: Record<string, (v: unknown) => boolean>) =>
  record(v) && Object.entries(shape).every(([key, guard]) => guard(v[key]));
const choices =
  (...values: string[]) =>
  (v: unknown) =>
    str(v) && values.includes(v);
const tuple = (n: number) => (v: unknown) =>
  Array.isArray(v) && v.length === n && v.every(str);
export const isFileMenuAction = (v: unknown): v is T.FileMenuAction =>
  choices(
    "new_project",
    "open_project",
    "open_file",
    "save_project",
    "close_project",
    "exit",
  )(v);
export const isCloseDecision = (v: unknown): v is T.CloseDecision =>
  choices("save", "discard", "cancel")(v);
export const isJson = (v: unknown): v is T.Json =>
  v === null ||
  str(v) ||
  num(v) ||
  bool(v) ||
  (Array.isArray(v)
    ? v.every(isJson)
    : record(v) && Object.values(v).every(isJson));
export const isReadOptions = (v: unknown): v is T.SourceReadOptions =>
  fields(v, {
    sheet: nullable(str),
    separator: nullable(str),
    parse_errors: choices("strict", "tolerant"),
  });
export const isOptions = (v: unknown): v is T.ExecutionOptions =>
  fields(v, {
    mode: choices("auto", "in_memory", "chunked"),
    batch_rows: num,
    temp_dir: nullable(str),
    row_limit: nullable(num),
    source_options: map(isReadOptions),
    source_snapshots: map(str),
    include_examples: bool,
    contracts: map(isContract),
  });
const fingerprint = (v: unknown): v is T.Fingerprint =>
  fields(v, {
    path: str,
    bytes: num,
    modified_nanos: nullable(num),
    modified_nanos_text: optional(nullable(str)),
  });
export const isSourceFingerprints = (v: unknown): v is T.Fingerprint[] =>
  array(fingerprint)(v);
export function isPreview(v: unknown): v is T.DataPreview {
  if (
    !fields(v, {
      dataset_id: str,
      row_count: num,
      column_names: strings,
      rows: array(strings),
      offset: num,
      total_rows: num,
      total_columns: num,
    }) ||
    !record(v) ||
    !Array.isArray(v.rows) ||
    !Array.isArray(v.column_names)
  )
    return false;
  const width = v.column_names.length;
  return v.rows.every((row) => Array.isArray(row) && row.length === width);
}
const histogram = (v: unknown) =>
  fields(v, { edges: numbers, counts: numbers });
const column = (v: unknown) =>
  fields(v, {
    name: str,
    data_type: str,
    null_count: num,
    non_finite_count: num,
    null_percent: num,
    unique_count: nullable(num),
    mean: nullable(num),
    std: nullable(num),
    min: nullable(num),
    q25: nullable(num),
    median: nullable(num),
    q75: nullable(num),
    max: nullable(num),
    skewness: nullable(num),
    kurtosis: nullable(num),
    count: nullable(num),
    top_value: nullable(str),
    top_frequency: nullable(num),
    value_counts: array((v) => fields(v, { value: str, count: num })),
    histogram: nullable(histogram),
  });
const correlation = (v: unknown) =>
  fields(v, {
    columns: strings,
    values: array(numbers),
    defined: array(array(bool)),
    pair_counts: array(numbers),
  });
const summary = (v: unknown) =>
  fields(v, {
    dataset_id: str,
    path: str,
    row_count: num,
    column_count: num,
    duplicate_rows: num,
    columns: array(column),
    missingness: (v) =>
      fields(v, {
        columns: strings,
        sampled_rows: array(array(bool)),
        total_missing_cells: num,
      }),
    correlation: nullable(correlation),
    pairplot: nullable((v) =>
      fields(v, { columns: strings, values: array(array(nullable(num))) }),
    ),
    preview: isPreview,
  });
const exact = (v: unknown) =>
  fields(v, {
    name: str,
    data_type: str,
    non_null_count: num,
    finite_count: num,
    non_finite_count: num,
    null_count: num,
    min: nullable(num),
    max: nullable(num),
    mean: nullable(num),
    std: nullable(num),
  });
const sampling = (v: unknown) =>
  fields(v, {
    seed: num,
    sampled_rows: num,
    total_rows: num,
    max_rows: num,
    max_bytes: num,
  });
export const isProfile = (v: unknown): v is T.DatasetProfile =>
  fields(v, {
    schema_version: num,
    dataset_id: str,
    path: str,
    row_count: num,
    column_count: num,
    exact_columns: array(exact),
    sample_profile: summary,
    sampling,
    preview: isPreview,
  });
export const isCatalogExploration = (v: unknown): v is T.CatalogExploration =>
  fields(v, {
    datasets: array((v) =>
      fields(v, {
        source_id: str,
        alias: str,
        path: str,
        row_count: num,
        column_count: num,
        coverage: choices("sample", "full"),
        exact_columns: array(exact),
        columns: array(column),
        correlation: nullable(correlation),
        pairplot: nullable((v) =>
          fields(v, { columns: strings, values: array(array(nullable(num))) }),
        ),
        sampling,
      }),
    ),
    failures: array((v) =>
      fields(v, { source_id: str, alias: str, message: str }),
    ),
  });
function isDensityGrid(v: unknown): v is T.DensityGrid {
  if (
    !fields(v, {
      source_id: str,
      alias: str,
      x_edges: numbers,
      y_edges: numbers,
      counts: array(numbers),
      paired_rows: num,
      total_rows: num,
    }) ||
    !record(v) ||
    !Array.isArray(v.x_edges) ||
    !Array.isArray(v.y_edges) ||
    !Array.isArray(v.counts)
  )
    return false;
  const width = v.x_edges.length - 1;
  return (
    width > 0 &&
    v.y_edges.length > 1 &&
    v.counts.length === v.y_edges.length - 1 &&
    v.counts.every((row) => Array.isArray(row) && row.length === width)
  );
}
export const isPlotDensity = (v: unknown): v is T.PlotDensity =>
  fields(v, {
    x: str,
    y: str,
    grids: array(isDensityGrid),
    failures: array((v) =>
      fields(v, { source_id: str, alias: str, message: str }),
    ),
  });
const isScatterImage = (v: unknown, maxSeries: number): v is T.PlotScatter =>
  fields(v, {
    colors: optional(
      (value) =>
        Array.isArray(value) &&
        value.length <= maxSeries &&
        value.every(
          (color: unknown) =>
            typeof color === "string" && /^#[0-9a-f]{6}$/.test(color),
        ),
    ),
    x: str,
    y: str,
    coverage: choices("sample", "full"),
    png_base64: (value) =>
      str(value) &&
      value.length < 4_000_000 &&
      value.startsWith("iVBORw0KGgo") &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(value),
    width: (value) => value === 960,
    height: (value) => value === 600,
    datasets: (value) =>
      Array.isArray(value) &&
      value.length <= maxSeries &&
      value.every(
        (dataset) =>
          fields(dataset, {
            source_id: str,
            alias: str,
            total_rows: num,
            paired_rows: num,
            plotted_rows: num,
          }) &&
          record(dataset) &&
          Number.isSafeInteger(dataset.total_rows) &&
          Number.isSafeInteger(dataset.paired_rows) &&
          Number.isSafeInteger(dataset.plotted_rows) &&
          Number(dataset.plotted_rows) >= 0 &&
          Number(dataset.plotted_rows) <= Number(dataset.paired_rows) &&
          Number(dataset.paired_rows) <= Number(dataset.total_rows),
      ),
    failures: array((value) =>
      fields(value, { source_id: str, alias: str, message: str }),
    ),
  });
export const isPlotScatter = (v: unknown): v is T.PlotScatter =>
  isScatterImage(v, 6);
export const isChartPlot = (v: unknown): v is T.PlotScatter =>
  isScatterImage(v, 72);
export const isPlotRelationship = (v: unknown): v is T.PlotRelationship =>
  isPlotScatter(v) &&
  v.coverage === "full" &&
  fields(v, {
    kind: choices("scatter", "bubble", "pairplot", "parallel", "sequence"),
    features: (value) =>
      Array.isArray(value) &&
      value.length >= 1 &&
      value.length <= 4 &&
      value.every(str),
  });
const table = (v: unknown) =>
  fields(v, {
    name: str,
    path: str,
    read_options: optional(nullable(isReadOptions)),
  });
export function isOperation(v: unknown): v is T.PipelineOp {
  if (!record(v)) return false;
  switch (v.action) {
    case "filter":
      return fields(v, { column: str, op: str, value: isJson });
    case "cast":
      return fields(v, { column: str, to: str });
    case "derive":
      return fields(v, { column: str, expression: str });
    case "impute":
      return fields(v, { column: str, strategy: str, value: optional(isJson) });
    case "winsorize":
      return fields(v, {
        column: str,
        lower: optional(num),
        upper: optional(num),
      });
    case "drop_nulls":
    case "drop_duplicates":
      return fields(v, { columns: optional(strings) });
    case "filter_not_null":
      return str(v.column);
    case "limit":
      return num(v.n) && Number.isSafeInteger(v.n) && v.n >= 0;
    default:
      return false;
  }
}
export const isPipeline = (v: unknown): v is T.PipelineConfig =>
  fields(v, {
    name: str,
    sources: array(table),
    joins: array((v) =>
      fields(v, {
        left: str,
        right: str,
        on: strings,
        how: choices("inner", "left", "full"),
      }),
    ),
    transformations: array(isOperation),
    outputs: optional(
      array((v) =>
        fields(v, {
          name: str,
          path: str,
          compression: str,
          partition_by: strings,
          from_step: optional(
            nullable((v) => num(v) && Number.isSafeInteger(v) && v >= 0),
          ),
          transformations: array(isOperation),
          quality: optional(
            nullable((v) =>
              fields(v, { contract: str, mode: choices("enforce", "report") }),
            ),
          ),
        }),
      ),
    ),
    sink: (v) =>
      fields(v, { path: str, compression: str, partition_by: strings }),
    quality: optional(
      nullable((v) =>
        fields(v, { contract: str, mode: choices("enforce", "report") }),
      ),
    ),
  });
export function isRule(v: unknown): v is T.Rule {
  if (!record(v)) return false;
  switch (v.type) {
    case "not_null":
    case "unique":
      return str(v.column);
    case "min_value":
    case "max_value":
    case "null_ratio_max":
      return str(v.column) && num(v.value);
    case "regex":
      return str(v.column) && str(v.pattern);
    case "allowed_set":
      return str(v.column) && array(isJson)(v.values);
    case "row_count":
      return optional(nullable(num))(v.min) && optional(nullable(num))(v.max);
    default:
      return false;
  }
}
export const isContract = (v: unknown): v is T.Contract =>
  fields(v, { schema: map(str), rules: array(isRule) });
const drift = (v: unknown) =>
  fields(v, {
    is_drifted: bool,
    missing_columns: strings,
    unexpected_columns: strings,
    type_mismatches: array(tuple(3)),
  });
export const isQuality = (v: unknown): v is T.QualityReport =>
  fields(v, {
    all_passed: bool,
    total_rules: num,
    passed_rules: num,
    failed_rules: num,
    results: array((v) =>
      fields(v, {
        rule: str,
        column: str,
        passed: bool,
        violation_count: num,
        details: str,
        examples: optional(
          array((v) => fields(v, { row_index: num, values: strings })),
        ),
      }),
    ),
    schema_drift: nullable(drift),
    example_columns: optional(strings),
  });
export function isWorkflow(v: unknown): v is T.Workflow {
  if (!record(v)) return false;
  switch (v.kind) {
    case "open_dataset":
      return str(v.path);
    case "eda":
      return fields(v, {
        path: str,
        report_path: nullable(str),
        interactive_report_path: nullable(str),
        plots_directory: nullable(str),
      });
    case "query":
      return fields(v.request, {
        query: str,
        tables: array(table),
        output_path: nullable(str),
      });
    case "validation":
      return fields(v, { dataset_path: str, rules_path: str, strict: bool });
    case "pipeline":
      return isPipeline(v.config);
    case "conversion":
      return fields(v.request, {
        input: str,
        output: str,
        target: str,
        compression: str,
        partition_by: strings,
      });
    default:
      return false;
  }
}
export const isPlan = (v: unknown): v is T.ExecutionPlan =>
  fields(v, {
    sources: array(fingerprint),
    input_bytes: num,
    estimated_expanded_bytes: num,
    resolved_mode: choices("auto", "in_memory", "chunked"),
    batch_rows: num,
    global_operations: strings,
    additional_passes: num,
    uses_temporary_files: bool,
    warnings: strings,
  });
const error = (v: unknown) => fields(v, { code: str, message: str });
export const isRun = (v: unknown): v is T.RunReport =>
  fields(v, {
    schema_version: num,
    run_id: str,
    workflow: str,
    cassandra_version: str,
    polars_version: str,
    started_unix_ms: num,
    duration_ms: num,
    status: str,
    options: isOptions,
    configuration: isWorkflow,
    plan: isPlan,
    outputs: strings,
    rows_written: nullable(num),
    stages: array((v) => fields(v, { name: str, duration_ms: num })),
    warnings: strings,
    error: nullable(error),
    quality: nullable(isQuality),
    peak_workspace_bytes: num,
    external_sort_runs: num,
    external_sort_bytes: num,
    sampling: nullable(sampling),
    result_rows: nullable(num),
    result_schema: array(tuple(2)),
  });
function payload(v: unknown): boolean {
  if (!record(v)) return false;
  switch (v.kind) {
    case "profile":
      return isProfile(v.profile);
    case "pipeline":
      return (
        isProfile(v.profile) &&
        str(v.output_path) &&
        nullable(isQuality)(v.quality) &&
        optional(
          array((v) =>
            fields(v, {
              name: str,
              output_path: str,
              rows: num,
              published: bool,
              quality: nullable(isQuality),
            }),
          ),
        )(v.outputs)
      );
    case "query":
      return isPreview(v.preview) && nullable(str)(v.output_path);
    case "validation":
      return fields(v.validation, {
        report: isQuality,
        strict: bool,
        failed: bool,
      });
    case "conversion":
      return fields(v, {
        files_converted: num,
        output_path: str,
        rows_written: num,
      });
    default:
      return false;
  }
}
export const isWorkflowResponse = (v: unknown): v is T.WorkflowResponse =>
  fields(v, {
    schema_version: (v) => v === 2,
    run_id: str,
    failed: bool,
    result: nullable(payload),
    run: isRun,
  });
export const isJob = (v: unknown): v is T.JobUpdate =>
  fields(v, {
    jobId: str,
    kind: str,
    title: str,
    status: choices("queued", "running", "succeeded", "failed", "cancelled"),
    stage: str,
    message: optional(nullable(str)),
    error: optional(
      nullable((v) => error(v) && record(v) && bool(v.recoverable)),
    ),
  });
export const isCapabilities = (v: unknown): v is T.Capabilities =>
  fields(v, {
    schema_version: (v) => v === 2,
    large_file_bytes: num,
    default_batch_rows: num,
    modes: strings,
    incremental_formats: strings,
    limits: (v) =>
      fields(v, {
        memory_bytes: num,
        temp_bytes: num,
        max_jobs: num,
        max_queued_jobs: num,
      }),
    cancellation: str,
  });
export const isMetadata = (v: unknown): v is T.SourceMetadata =>
  fields(v, {
    path: str,
    fingerprint,
    sheets: strings,
    columns: array(tuple(2)),
    preview: isPreview,
    read_options: isReadOptions,
  });
const storage = choices("references", "snapshots");
export const isPreferences = (v: unknown): v is T.Preferences =>
  fields(v, { storage_mode: storage });
const databaseConnection = (v: unknown) =>
  record(v) &&
  (v.engine === "sqlite"
    ? str(v.path)
    : v.engine === "postgres" &&
      fields(v, {
        host: str,
        port: num,
        initial_database: str,
        user: str,
        tls: bool,
        ca_path: nullable(str),
      }));
const databaseTable = (v: unknown) =>
  fields(v, { database: str, schema: str, table: str });
const catalog = (v: unknown) =>
  fields(v, {
    id: str,
    alias: str,
    path: str,
    read_options: isReadOptions,
    fingerprint: nullable(fingerprint),
    database: optional((v) =>
      fields(v, {
        connection: databaseConnection,
        table: databaseTable,
        connected: bool,
      }),
    ),
  });
const mlTask = choices("classification", "regression", "clustering");
const mlJoin = (v: unknown) =>
  fields(v, {
    source_id: str,
    how: choices("left", "inner"),
    cardinality: choices(
      "one_to_one",
      "one_to_many",
      "many_to_one",
      "many_to_many",
    ),
    keys: array((key) => fields(key, { left: str, right: str })),
  });
const mlRequest = (v: unknown) =>
  fields(v, {
    sources: array(catalog),
    combine: (value) =>
      record(value) &&
      (value.kind === "append" ||
        fields(value, {
          kind: choices("join"),
          base_id: str,
          steps: array(mlJoin),
        })),
    task: mlTask,
    predictors: strings,
    target: nullable(str),
    split: (value) =>
      record(value) &&
      num(value.test_percent) &&
      (value.kind === "random" ||
        (choices("group", "temporal")(value.kind) && str(value.column))),
    seed: num,
    models: array(isMlModel),
  });
const isMlSummary = (v: unknown): v is Ml.MlSummary =>
  fields(v, {
    id: str,
    started_unix_ms: num,
    task: mlTask,
    models: array(isMlAlgorithm),
    status: choices("succeeded", "partial", "failed", "cancelled"),
  });
export const isMlHistory = (v: unknown): v is Ml.MlSummary[] =>
  array(isMlSummary)(v);
export const isMlCapabilities = (v: unknown): v is Ml.MlCapabilities =>
  fields(v, {
    available: bool,
    reason: nullable(str),
    protocol: num,
  });
const mlDiagnostic = (v: unknown) => {
  if (!record(v)) return false;
  if (v.kind === "classification") {
    const { labels, matrix } = v;
    return (
      Array.isArray(labels) &&
      strings(labels) &&
      labels.length <= 50 &&
      Array.isArray(matrix) &&
      matrix.length === labels.length &&
      matrix.every(
        (row) =>
          Array.isArray(row) && row.length === labels.length && numbers(row),
      )
    );
  }
  if (v.kind === "regression") {
    const { actual, predicted, residual } = v;
    return (
      Array.isArray(actual) &&
      Array.isArray(predicted) &&
      Array.isArray(residual) &&
      actual.length <= 1000 &&
      actual.length === predicted.length &&
      actual.length === residual.length &&
      numbers(actual) &&
      numbers(predicted) &&
      numbers(residual)
    );
  }
  const { x, y, labels } = v;
  return (
    v.kind === "clustering" &&
    Array.isArray(x) &&
    Array.isArray(y) &&
    Array.isArray(labels) &&
    x.length <= 1000 &&
    x.length === y.length &&
    x.length === labels.length &&
    numbers(x) &&
    numbers(y) &&
    numbers(labels) &&
    fields(v, {
      components: (n) => n === 1 || n === 2,
      silhouette_rows: num,
      clusters: array((value) => fields(value, { label: num, count: num })),
    })
  );
};
const mlPlotData = (v: unknown) => {
  if (
    !record(v) ||
    !Array.isArray(v.predicted) ||
    !numbers(v.predicted) ||
    v.predicted.length > 150 ||
    !v.predicted.length
  )
    return false;
  const rows = v.predicted.length;
  const values = (value: unknown) =>
    Array.isArray(value) && value.length === rows && numbers(value);
  return fields(v, {
    predicted: values,
    actual: nullable(values),
    features: (value) =>
      Array.isArray(value) &&
      value.length <= 6 &&
      value.every((feature) =>
        fields(feature, {
          name: str,
          values: (points) =>
            Array.isArray(points) &&
            points.length === rows &&
            points.every(nullable(num)),
        }),
      ),
    projection: nullable((value) =>
      fields(value, {
        x: values,
        y: values,
        components: (n) => n === 1 || n === 2,
      }),
    ),
    importance: nullable((value) =>
      fields(value, {
        method: choices("impurity", "absolute_coefficient"),
        features: (features) =>
          Array.isArray(features) &&
          features.length <= 20 &&
          features.every((feature) =>
            fields(feature, { name: str, value: (n) => num(n) && n >= 0 }),
          ),
      }),
    ),
  });
};
export const isMlReport = (v: unknown): v is Ml.MlReport =>
  fields(v, {
    protocol: (value) => value === 1,
    summary: isMlSummary,
    request: mlRequest,
    fingerprints: array(fingerprint),
    snapshots: array((value) =>
      fields(value, { original: fingerprint, snapshot: str, sha256: str }),
    ),
    sources: array((value) => fields(value, { source_id: str, rows: num })),
    joins: array((value) =>
      fields(value, {
        source_id: str,
        left_rows: num,
        right_rows: num,
        matched_left: num,
        matched_right: num,
        unmatched_left: num,
        unmatched_right: num,
        discarded_left: num,
        discarded_right: num,
        output_rows: num,
      }),
    ),
    versions: map(str),
    error: nullable(str),
    training: nullable((value) =>
      fields(value, {
        train_rows: num,
        test_rows: num,
        excluded_rows: num,
        features: array((feature) =>
          fields(feature, {
            name: str,
            kind: choices("numeric", "categorical"),
          }),
        ),
        models: array((model) =>
          fields(model, {
            metrics: map(nullable(num)),
            diagnostic: nullable(mlDiagnostic),
            plots: optional(nullable(mlPlotData)),
            error: nullable(str),
            warnings: strings,
          }),
        ),
      }),
    ),
  });
export const mlJobReport = (v: unknown): Ml.MlReport | null =>
  record(v) && isMlReport(v.report) ? v.report : null;
export const isDatabaseDiscovery = (v: unknown): v is T.DatabaseDiscovery =>
  fields(v, {
    databases: strings,
    tables: array(databaseTable),
    warnings: strings,
  });
export const isDatabaseImport = (v: unknown): v is T.DatabaseImport =>
  fields(v, { entries: array(catalog), warnings: strings });
export const isDatabaseRefresh = (v: unknown): v is T.DatabaseRefresh =>
  fields(v, { fingerprint, warnings: strings });
export const isSchemaGraph = (v: unknown): v is T.SchemaGraph =>
  fields(v, {
    tables: array((v) =>
      fields(v, {
        id: str,
        name: str,
        primary_key: strings,
        columns: array((v) =>
          fields(v, { name: str, data_type: str, nullable: bool }),
        ),
      }),
    ),
    foreign_keys: array((v) =>
      fields(v, {
        source: str,
        columns: strings,
        target: str,
        referenced_columns: strings,
        resolved: bool,
      }),
    ),
    warnings: strings,
  });
const projectRun = (v: unknown) =>
  fields(v, {
    run: isRun,
    profile: nullable(isProfile),
    sample_file: nullable(str),
    sources: array((v) =>
      fields(v, { original: fingerprint, snapshot: str, sha256: str }),
    ),
  });
export const isQueryHistoryEntry = (v: unknown): v is T.QueryHistoryEntry =>
  fields(v, {
    id: str,
    query: str,
    tables: strings,
    executed_at: (v) => str(v) && Number.isFinite(Date.parse(v)),
    status: choices(
      "running",
      "succeeded",
      "failed",
      "cancelled",
      "interrupted",
    ),
    job_id: nullable(str),
    duration_ms: nullable((v) => num(v) && Number.isSafeInteger(v) && v >= 0),
    error: nullable(str),
  });
export const isProject = (v: unknown): v is T.ProjectManifest =>
  fields(v, {
    schema_version: (v) => v === 1,
    name: str,
    storage_mode: nullable(storage),
    catalog: array(catalog),
    sql_documents: optional(array((v) => fields(v, { id: str, path: str }))),
    queries: array((v) =>
      fields(v, { name: str, query: str, tables: strings }),
    ),
    pipelines: array(isPipeline),
    contracts: array(isContract),
    options: isOptions,
    history: array(projectRun),
    workspace: optional(
      nullable((v) =>
        fields(v, {
          query: str,
          query_history: optional(array(isQueryHistoryEntry)),
          tables: strings,
          pipeline: nullable(isPipeline),
          contract: nullable(isContract),
          contract_path: nullable(str),
          eda: optional(
            nullable((v) =>
              fields(v, {
                report_format: choices("interactive", "static"),
                report_directory: nullable(str),
                plots_directory: nullable(str),
              }),
            ),
          ),
        }),
      ),
    ),
  });
export const isOpenProject = (v: unknown): v is T.OpenProject =>
  fields(v, {
    project: isProject,
    sources: array((v) =>
      fields(v, {
        id: str,
        status: choices("available", "changed", "missing"),
        last_read_ms: optional(num),
      }),
    ),
  });
const comparisonInput = (v: unknown) =>
  record(v) &&
  ((v.kind === "source" && str(v.path) && isReadOptions(v.read_options)) ||
    (v.kind === "saved_run" && str(v.project) && str(v.run_id)));
export const isComparison = (v: unknown): v is T.ComparisonReport =>
  fields(v, {
    schema_version: (v) => v === 1,
    left_source: comparisonInput,
    right_source: comparisonInput,
    left_rows: num,
    right_rows: num,
    schema_drift: drift,
    columns: array((v) =>
      fields(v, {
        name: str,
        left: nullable(exact),
        right: nullable(exact),
        sampled_left_unique: nullable(num),
        sampled_right_unique: nullable(num),
        numeric: nullable((v) =>
          fields(v, {
            ks_distance: nullable(num),
            edges: numbers,
            left_counts: numbers,
            right_counts: numbers,
          }),
        ),
        categorical: nullable((v) =>
          fields(v, {
            categories: strings,
            left_counts: numbers,
            right_counts: numbers,
            other_index: num,
          }),
        ),
      }),
    ),
    left_sampling: sampling,
    right_sampling: sampling,
    warnings: strings,
  });
export function decode<T>(
  value: unknown,
  guard: (v: unknown) => v is T,
  label: string,
): T {
  if (!guard(value))
    throw new Error(`Invalid ${label} received from the backend`);
  return value;
}
export const errorMessage = (error: unknown) =>
  record(error) && str(error.message) ? error.message : String(error);
