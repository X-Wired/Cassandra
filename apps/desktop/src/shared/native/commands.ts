import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import * as D from "./decode";
import type * as T from "./types";
import type { MlRequest, MlScope } from "./mlTypes";

async function call<T>(
  command: string,
  args: Record<string, unknown>,
  guard: (v: unknown) => v is T,
): Promise<T> {
  return D.decode(await invoke<unknown>(command, args), guard, command);
}
const isString = (v: unknown): v is string => typeof v === "string";
export const native = {
  subscribeFileDrop: (onDrop: (event: DragDropEvent) => void) =>
    getCurrentWebview().onDragDropEvent(({ payload }) => onDrop(payload)),
  configureFileMenu: (state: T.FileMenuState) =>
    invoke<void>("configure_file_menu", state),
  confirmProjectClose: () =>
    call("confirm_project_close", {}, D.isCloseDecision),
  exitApplication: () => invoke<void>("exit_application"),
  subscribeFileMenu: (
    onAction: (action: T.FileMenuAction) => void,
    onError: (error: unknown) => void,
  ) =>
    listen<unknown>("cassandra://file-menu", ({ payload }) => {
      try {
        onAction(D.decode(payload, D.isFileMenuAction, "File menu action"));
      } catch (error) {
        onError(error);
      }
    }),
  capabilities: () => call("get_backend_capabilities", {}, D.isCapabilities),
  inspect: (request: T.WorkflowRequest) =>
    call("inspect_workflow_v2", { request }, D.isPlan),
  start: (
    request: T.WorkflowRequest,
    project?: { path: string; storage_mode: T.StorageMode },
  ) =>
    project
      ? call(
          "start_project_workflow",
          { request, path: project.path, storageMode: project.storage_mode },
          isString,
        )
      : call("start_workflow_v2", { request }, isString),
  getJob: async (jobId: string) => {
    const v = await invoke<unknown>("get_job", { jobId });
    return v === null ? null : D.decode(v, D.isJob, "job");
  },
  cancel: (jobId: string) => invoke<void>("cancel_job", { jobId }),
  preview: (datasetId: string, offset: number) =>
    call("get_preview", { datasetId, offset, limit: 100 }, D.isPreview),
  selectionPreview: (
    datasetId: string,
    offset: number,
    limit: number,
    columns: string[],
  ) =>
    call(
      "get_selection_preview",
      { datasetId, offset, limit, columns },
      D.isPreview,
    ),
  exportSelection: (selection: T.DatasetSelection, output: string) =>
    call("start_export_selection", { selection, output }, isString),
  openSelection: (selection: T.DatasetSelection) =>
    call("start_selection_dataset", { selection }, isString),
  close: (datasetId: string) => invoke<void>("close_dataset", { datasetId }),
  subscribe: (
    onJob: (job: T.JobUpdate) => void,
    onError: (error: unknown) => void,
  ) =>
    listen<unknown>("cassandra://job", ({ payload }) => {
      try {
        onJob(D.decode(payload, D.isJob, "job event"));
      } catch (error) {
        onError(error);
      }
    }),
  inspectSource: async (
    path: string,
    readOptions: T.SourceReadOptions,
    signal?: AbortSignal,
  ): Promise<T.SourceMetadata> => {
    const jobId = await call(
      "start_source_inspection",
      { path, readOptions },
      isString,
    );
    const abort = () => {
      void native.cancel(jobId).catch(() => undefined);
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      while (true) {
        if (signal?.aborted) {
          await native.cancel(jobId);
          throw new DOMException("Inspection cancelled", "AbortError");
        }
        const job = await native.getJob(jobId);
        if (!job) throw new Error("Inspection job no longer exists");
        if (job.status === "succeeded")
          return D.decode(job.result, D.isMetadata, "source metadata");
        if (job.status === "failed" || job.status === "cancelled")
          throw new Error(
            job.error?.message ?? job.message ?? "Inspection cancelled",
          );
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  },
  readSqlFile: (path: string) => call("read_sql_file", { path }, isString),
  readPipeline: (path: string) => call("read_pipeline", { path }, D.isPipeline),
  writePipeline: (path: string, config: T.PipelineConfig) =>
    invoke<void>("write_pipeline", { path, config }),
  readContract: (path: string) => call("read_contract", { path }, D.isContract),
  discoverQualityContracts: (root: string) =>
    call(
      "discover_quality_contracts",
      { root },
      (value): value is string[] =>
        Array.isArray(value) &&
        value.every((path: unknown) => typeof path === "string"),
    ),
  writeContract: (path: string, contract: T.Contract) =>
    invoke<void>("write_contract", { path, contract }),
  createProject: (path: string, name: string) =>
    call("create_project", { path, name }, D.isOpenProject),
  openProject: (path: string) =>
    call("open_project", { path }, D.isOpenProject),
  discoverProjectSources: (path: string, inputs: string[]) =>
    call("discover_project_sources", { path, inputs }, D.isSourceFingerprints),
  discoverDatabases: (
    path: string,
    connection: T.DatabaseConnection,
    databases: string[],
    password: string | null,
  ) =>
    call(
      "start_database_discovery",
      { path, request: { connection, databases, password } },
      isString,
    ),
  importDatabase: (
    path: string,
    connection: T.DatabaseConnection,
    tables: T.DatabaseTable[],
    connected: boolean,
    remember: boolean,
  ) =>
    call(
      "start_database_import",
      { path, request: { connection, tables, connected, remember } },
      isString,
    ),
  attachDatabase: (
    path: string,
    connection: T.DatabaseConnection,
    tables: T.DatabaseTable[],
    remember: boolean,
  ) =>
    call(
      "start_database_attach",
      { path, request: { connection, tables, remember } },
      isString,
    ),
  refreshDatabase: (
    path: string,
    id: string,
    password: string | null,
    remember: boolean,
  ) =>
    call("start_database_refresh", { path, id, password, remember }, isString),
  forgetDatabasePassword: (path: string, id: string) =>
    invoke<void>("forget_database_password", { path, id }),
  clearDatabaseSession: () => invoke<void>("clear_database_session"),
  inspectSqlSchema: (path: string, id: string) =>
    call("start_sql_schema", { path, id }, isString),
  saveProject: (path: string, project: T.ProjectManifest) =>
    invoke<void>("save_project", { path, project }),
  replayRun: (path: string, runId: string) =>
    call("replay_project_run", { path, runId }, isString),
  deleteRun: (path: string, runId: string) =>
    invoke<void>("delete_project_run", { path, runId }),
  preferences: () => call("read_preferences", {}, D.isPreferences),
  savePreferences: (preferences: T.Preferences) =>
    invoke<void>("write_preferences", { preferences }),
  compare: (request: T.ComparisonRequest) =>
    call("start_comparison", { request }, isString),
  mlCapabilities: () => call("get_ml_capabilities", {}, D.isMlCapabilities),
  startMlTraining: (request: MlRequest, scope: MlScope) =>
    call("start_ml_training", { request, scope }, isString),
  mlHistory: (scope: MlScope) => call("list_ml_runs", { scope }, D.isMlHistory),
  mlReport: (scope: MlScope, runId: string) =>
    call("get_ml_run", { scope, runId }, D.isMlReport),
  exportMlModel: (
    scope: MlScope,
    runId: string,
    modelIndex: number,
    output: string,
  ) => invoke<void>("export_ml_model", { scope, runId, modelIndex, output }),
  closeMlSession: (id: string) => invoke<void>("close_ml_session", { id }),
  exploreCatalog: (
    sources: T.CatalogEntry[],
    options: T.ExecutionOptions,
    coverage: T.PlotCoverage,
  ) =>
    call(
      "start_catalog_exploration",
      { request: { sources, options, coverage } },
      isString,
    ),
  plotDensity: (
    sources: T.CatalogEntry[],
    options: T.ExecutionOptions,
    x: string,
    y: string,
  ) =>
    call(
      "start_plot_density",
      { request: { sources, options, x, y } },
      isString,
    ),
  plotScatter: (
    sources: T.CatalogEntry[],
    options: T.ExecutionOptions,
    x: string,
    y: string,
    coverage: T.PlotCoverage,
  ) =>
    call(
      "start_scatter_plot",
      { request: { sources, options, x, y, coverage } },
      isString,
    ),
  plotRelationship: (
    sources: T.CatalogEntry[],
    options: T.ExecutionOptions,
    kind: T.RelationshipKind,
    features: string[],
  ) =>
    call(
      "start_relationship_plot",
      { request: { sources, options, kind, features } },
      isString,
    ),
  plotChart: (request: T.ChartRequest) =>
    call("start_chart_plot", { request }, isString),
};
export const chooseFile = async (title: string, extensions?: string[]) => {
  const selected = await open({
    title,
    multiple: false,
    ...(extensions
      ? { filters: [{ name: "Supported files", extensions }] }
      : {}),
  });
  return typeof selected === "string" ? selected : null;
};
export const chooseDirectory = async (title: string) => {
  const selected = await open({ title, multiple: false, directory: true });
  return typeof selected === "string" ? selected : null;
};
export const chooseDataFiles = async () => {
  const selected = await open({
    title: "Add datasets to project",
    multiple: true,
    filters: [
      { name: "Supported files", extensions: [...DATA_EXTENSIONS, "sql"] },
    ],
  });
  return Array.isArray(selected) ? selected : [];
};
export const saveFile = (
  title: string,
  defaultPath: string,
  extensions?: string[],
) =>
  save({
    title,
    defaultPath,
    ...(extensions
      ? { filters: [{ name: "Supported files", extensions }] }
      : {}),
  });
export const DATA_EXTENSIONS = [
  "csv",
  "tsv",
  "parquet",
  "pq",
  "arrow",
  "ipc",
  "feather",
  "xlsx",
  "xls",
  "xlsm",
  "xlsb",
  "json",
  "ndjson",
  "jsonl",
];
