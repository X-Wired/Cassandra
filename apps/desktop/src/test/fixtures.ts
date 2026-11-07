import {
  defaultOptions,
  defaultReadOptions,
  defaultPipeline,
  type DatasetProfile,
  type JobUpdate,
  type ProjectManifest,
  type RunReport,
  type WorkflowResponse,
  type PlotScatter,
} from "../shared/native/types";
export function makeScatter(
  coverage: PlotScatter["coverage"] = "sample",
): PlotScatter {
  return {
    x: "revenue",
    y: "quantity",
    coverage,
    png_base64:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    width: 960,
    height: 600,
    datasets: [
      {
        source_id: "source-1",
        alias: "data",
        total_rows: 120000,
        paired_rows: 119878,
        plotted_rows: coverage === "full" ? 119878 : 300,
      },
    ],
    failures: [],
  };
}
export function makeProfile(id = "dataset-1"): DatasetProfile {
  const preview = {
    dataset_id: id,
    row_count: 0,
    column_names: [],
    rows: [],
    offset: 0,
    total_rows: 0,
    total_columns: 0,
  };
  return {
    schema_version: 2,
    dataset_id: id,
    path: "D:/data.csv",
    row_count: 0,
    column_count: 0,
    exact_columns: [],
    sample_profile: {
      dataset_id: id,
      path: "D:/data.csv [sample only]",
      row_count: 0,
      column_count: 0,
      duplicate_rows: 0,
      columns: [],
      missingness: { columns: [], sampled_rows: [], total_missing_cells: 0 },
      correlation: null,
      pairplot: null,
      preview,
    },
    sampling: {
      seed: 42,
      sampled_rows: 0,
      total_rows: 0,
      max_rows: 50000,
      max_bytes: 67108864,
    },
    preview,
  };
}
export function makeRun(): RunReport {
  return {
    schema_version: 1,
    run_id: "run-1",
    workflow: "open_dataset",
    cassandra_version: "0.1.0",
    polars_version: "0.55.2",
    started_unix_ms: 1,
    duration_ms: 1,
    status: "succeeded",
    options: defaultOptions(),
    configuration: { kind: "open_dataset", path: "D:/data.csv" },
    plan: {
      sources: [],
      input_bytes: 0,
      estimated_expanded_bytes: 0,
      resolved_mode: "chunked",
      batch_rows: 65536,
      global_operations: [],
      additional_passes: 0,
      uses_temporary_files: true,
      warnings: [],
    },
    outputs: [],
    rows_written: null,
    stages: [],
    warnings: [],
    error: null,
    quality: null,
    peak_workspace_bytes: 0,
    external_sort_runs: 0,
    external_sort_bytes: 0,
    sampling: null,
    result_rows: 0,
    result_schema: [],
  };
}
export function makeResponse(id = "dataset-1"): WorkflowResponse {
  return {
    schema_version: 2,
    run_id: "run-1",
    failed: false,
    result: { kind: "profile", profile: makeProfile(id) },
    run: makeRun(),
  };
}
export function makeJob(
  id = "job-1",
  status: JobUpdate["status"] = "succeeded",
  session = "dataset-1",
): JobUpdate {
  return {
    jobId: id,
    kind: "workflow_v2",
    title: "Opening dataset",
    status,
    stage: status,
    result: status === "succeeded" ? makeResponse(session) : null,
  };
}
export function makeProject(): ProjectManifest {
  return {
    schema_version: 1,
    name: "Test project",
    storage_mode: null,
    catalog: [
      {
        id: "source-1",
        alias: "data",
        path: "D:/data.csv",
        read_options: defaultReadOptions(),
        fingerprint: null,
      },
    ],
    queries: [],
    pipelines: [],
    contracts: [],
    options: defaultOptions(),
    history: [],
    workspace: {
      query: "SELECT id FROM data",
      tables: ["data"],
      pipeline: defaultPipeline(),
      contract: { schema: {}, rules: [] },
      contract_path: null,
    },
  };
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
