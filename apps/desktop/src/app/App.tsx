import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BarChart3,
  BrainCircuit,
  Database,
  GitBranch,
  ShieldCheck,
  TerminalSquare,
  Workflow as WorkflowIcon,
  ArrowDownToLine,
  History,
  Network,
} from "lucide-react";
import { EdaPage, type EdaNavigation } from "../features/eda/EdaPage";
import {
  EntityRelationships,
  type SqlSchemaState,
} from "../features/eda/EntityRelationships";
import { SqlPage } from "../features/sql/SqlPage";
import { ConvertPage } from "../features/convert/ConvertPage";
import { EdaReports } from "../features/convert/EdaReports";
import { RecordPage } from "../features/record/RecordPage";
import { Notifications } from "../shared/ui/Notifications";
import { useNotifications } from "../shared/ui/useNotifications";
import {
  ALL_DATASETS,
  type CatalogExplorationState,
  type PlotDensityState,
  type PlotScatterState,
  scatterKey,
  type PlotRelationshipState,
} from "../features/eda/exploration";
import {
  selectionSource,
  usePlotSelection,
} from "../features/eda/usePlotSelection";
import { PipelinePage } from "../features/pipelines/PipelinePage";
import {
  PipelineOutputResults,
  PipelineOutputQuality,
} from "../features/pipelines/PipelineOutputResults";
import { QualityPage, QualityResults } from "../features/quality/QualityPage";
import type {
  QualityRun,
  QualityValidationInput,
} from "../features/quality/qualityModel";
import { ComparisonPage } from "../features/comparison/ComparisonPage";
import { MlPage } from "../features/ml/MlPage";
import { NeuralPage } from "../features/neural/NeuralPage";
import { ProjectPage, RunDetails } from "../features/projects/ProjectPage";
import {
  DatabaseDialog,
  type ProjectJob,
} from "../features/projects/DatabaseDialog";
import { WorkspaceStart } from "../features/projects/WorkspaceStart";
import { readRecentProjects } from "../features/projects/recentProjects";
import { useRecentProjects } from "../features/projects/useRecentProjects";
import { useProjectStartup } from "../features/projects/useProjectStartup";
import { ImportSource } from "../features/catalog/ImportSource";
import { QuickSourceDialog } from "../features/catalog/QuickSourceDialog";
import { SourceCatalog } from "../features/catalog/SourceCatalog";
import { sourceAlias } from "../features/catalog/sourceAlias";
import {
  native,
  chooseDataFiles,
  chooseDirectory,
  chooseFile,
  saveFile,
  DATA_EXTENSIONS,
} from "../shared/native/commands";
import {
  decode,
  errorMessage,
  isComparison,
  isCatalogExploration,
  isPlotDensity,
  isPlotScatter,
  isWorkflowResponse,
  isMetadata,
  isPlotRelationship,
  isSchemaGraph,
  isDatabaseRefresh,
} from "../shared/native/decode";
import {
  defaultOptions,
  defaultPipeline,
  defaultReadOptions,
  type Capabilities,
  type CatalogEntry,
  type DatabaseImport,
  type DatabaseRefresh,
  type ComparisonInput,
  type ComparisonReport,
  type Contract,
  type DatasetProfile,
  type ExecutionPlan,
  type ExecutionOptions,
  type FileMenuAction,
  type FileMenuState,
  type JobUpdate,
  type OpenProject,
  type Preferences,
  type ProjectEdaSettings,
  type ProjectManifest,
  type QualityReport,
  type RunReport,
  type SourceMetadata,
  type Workflow,
  type WorkflowRequest,
  type PlotCoverage,
  type PipelineOutputResult,
  type DatasetSelection,
  type SelectionDestination,
  type PlotInput,
  type RelationshipKind,
} from "../shared/native/types";
import { useJobs } from "../shared/jobs/useJobs";
import { JobCenter } from "../shared/jobs/JobCenter";
import { usePreviewSession } from "../shared/native/usePreviewSession";
import { PagedDataTable } from "../shared/ui/PagedDataTable";
import { WorkflowTabs } from "../shared/ui/WorkflowTabs";
import { ExecutionSummary } from "../shared/ui/ExecutionSummary";
import { ExecutionControls } from "../shared/ui/ExecutionControls";
import { ProfileSummary } from "../shared/ui/ProfileSummary";
import { useFileMenu } from "./useFileMenu";
import { FileMenu } from "./FileMenu";
import { useProjectAutosave } from "../features/projects/useProjectAutosave";
import {
  QUERY_HISTORY_LIMIT,
  finishQueryHistory,
  readStandaloneHistory,
  restoreQueryHistory,
  writeStandaloneHistory,
} from "../features/sql/queryHistory";
import type { QueryHistoryEntry } from "../shared/native/types";
import type { MlScope } from "../shared/native/mlTypes";
import { neuralNative, type NeuralScope } from "../shared/native/neural";

type Page =
  | "Overview"
  | "EDA"
  | "SQL Lab"
  | "Data Quality"
  | "Pipelines"
  | "Convert"
  | "Compare"
  | "Machine Learning"
  | "Neural Network Lab"
  | "Record";
const navigation = [
  { page: "Overview", icon: Database },
  { page: "EDA", icon: BarChart3 },
  { page: "SQL Lab", icon: TerminalSquare },
  { page: "Data Quality", icon: ShieldCheck },
  { page: "Pipelines", icon: WorkflowIcon },
  { page: "Compare", icon: GitBranch },
  { page: "Machine Learning", icon: BrainCircuit },
  { page: "Neural Network Lab", icon: Network },
  { page: "Convert", icon: ArrowDownToLine },
  { page: "Record", icon: History },
] satisfies { page: Page; icon: typeof Database }[];
class SupersededRequest extends Error {}
const usesCustomMenu = !navigator.platform.startsWith("Mac");
const defaultEdaSettings: ProjectEdaSettings = {
  report_format: "interactive",
  report_directory: null,
  plots_directory: null,
};
export function App() {
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const [startupProject] = useState(() => readRecentProjects()[0]?.path ?? "");
  return (
    <Workbench
      key={workspaceVersion}
      startupProject={workspaceVersion === 0 ? startupProject : ""}
      onReset={() => setWorkspaceVersion((version) => version + 1)}
    />
  );
}

function Workbench({
  onReset,
  startupProject,
}: {
  onReset: () => void;
  startupProject: string;
}) {
  const [page, setPage] = useState<Page>("Overview");
  const [mlVisited, setMlVisited] = useState(false);
  const [mlSession, setMlSession] = useState(() => crypto.randomUUID());
  const [neuralVisited, setNeuralVisited] = useState(false);
  const [neuralSession, setNeuralSession] = useState(() => crypto.randomUUID());
  const { notifications, notify, dismiss, clear } = useNotifications();
  const onError = useCallback(
    (error: unknown) =>
      notify({
        type: "error",
        title: "Action failed",
        description: errorMessage(error),
      }),
    [notify],
  );
  const { jobs, run, cancel, supersede, isActive, settleAll, settleOwner } =
    useJobs(onError);
  const {
    projects: recentProjects,
    remember: rememberRecentProject,
    rename: renameRecentProject,
  } = useRecentProjects(onError);
  const restoreProject = useRef<
    ((root: string, loaded: OpenProject) => void) | null
  >(null);
  const {
    opening: isRestoringProject,
    pending: startupPending,
    skip: skipStartup,
  } = useProjectStartup(
    startupProject,
    (root, loaded) => restoreProject.current?.(root, loaded),
    onError,
  );
  const eda = usePreviewSession(onError),
    sqlSession = usePreviewSession(onError),
    pipelineSession = usePreviewSession(onError);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]),
    [activeId, setActiveId] = useState(""),
    [metadata, setMetadata] = useState<Record<string, [string, string][]>>({});
  const [quickSourceOpen, setQuickSourceOpen] = useState(false);
  const [sourceImport, setSourceImport] = useState<{
      path: string;
      destination: "EDA" | "SQL Lab" | "Single file";
    } | null>(null),
    [isSingleFile, setIsSingleFile] = useState(false),
    [capabilities, setCapabilities] = useState<Capabilities | null>(null),
    [options, setOptions] = useState(defaultOptions);
  const [profile, setProfile] = useState<DatasetProfile | null>(null),
    [pipelineProfile, setPipelineProfile] = useState<DatasetProfile | null>(
      null,
    ),
    [qualityRun, setQualityRun] = useState<QualityRun | null>(null),
    [pipelineQuality, setPipelineQuality] = useState<QualityReport | null>(
      null,
    );
  const [edaAll, setEdaAll] = useState(false);
  const [selectionStarting, setSelectionStarting] = useState(false);
  const [selectionRegistering, setSelectionRegistering] = useState(false);
  const selectionPending = useRef(false);
  const [plotCoverage, setPlotCoverage] = useState<PlotCoverage>("sample");
  const [plotInput, setPlotInput] = useState<PlotInput>("dataset");
  const [edaSelection, setEdaSelection] = useState<DatasetSelection | null>(
    null,
  );
  const selectedPlots = usePlotSelection(run, supersede, onError);
  const currentPlotSelection =
    edaSelection?.dataset_id === profile?.dataset_id ? edaSelection : null;
  const selectionKey = JSON.stringify(currentPlotSelection);
  const selectionProfile =
    selectedPlots.state.status === "ready" &&
    selectedPlots.state.key === selectionKey
      ? selectedPlots.state.profile
      : null;
  const [plotRelationship, setPlotRelationship] =
    useState<PlotRelationshipState>({ status: "idle" });
  const [plotDensity, setPlotDensity] = useState<PlotDensityState>({
    status: "idle",
  });
  const [plotScatter, setPlotScatter] = useState<PlotScatterState>({
    status: "idle",
  });
  const [catalogExploration, setCatalogExploration] =
    useState<CatalogExplorationState>({ status: "idle" });
  const [sql, setSql] = useState("SELECT * FROM data LIMIT 100"),
    [sqlColumns, setSqlColumns] = useState<string[]>([]),
    [tables, setTables] = useState<string[]>([]),
    [sqlOutput, setSqlOutput] = useState("");
  const [queryHistory, setQueryHistory] = useState<QueryHistoryEntry[]>(
    readStandaloneHistory,
  );
  const queryHistoryRef = useRef(queryHistory);
  const updateQueryHistory = useCallback(
    (update: (history: QueryHistoryEntry[]) => QueryHistoryEntry[]) => {
      const next = update(queryHistoryRef.current).slice(
        0,
        QUERY_HISTORY_LIMIT,
      );
      queryHistoryRef.current = next;
      setQueryHistory(next);
    },
    [],
  );
  const recordQueryAttempt = (query: string, aliases: string[]) => {
    const entry: QueryHistoryEntry = {
      id: crypto.randomUUID(),
      query,
      tables: aliases,
      executed_at: new Date().toISOString(),
      status: "running",
      job_id: null,
      duration_ms: null,
      error: null,
    };
    updateQueryHistory((history) => [entry, ...history]);
    return entry.id;
  };
  const failQueryAttempt = (id: string, error: unknown) =>
    updateQueryHistory((history) =>
      history.map((entry) =>
        entry.id === id
          ? {
              ...entry,
              status:
                error instanceof SupersededRequest ? "cancelled" : "failed",
              error: errorMessage(error),
            }
          : entry,
      ),
    );
  const [pipeline, setPipeline] = useState(defaultPipeline),
    [pipelineJobId, setPipelineJobId] = useState(""),
    [pipelineStarting, setPipelineStarting] = useState(false),
    [qualityJobId, setQualityJobId] = useState(""),
    [qualityStarting, setQualityStarting] = useState(false),
    [contract, setContract] = useState<Contract>({ schema: {}, rules: [] }),
    [contractPath, setContractPath] = useState(""),
    [qualityPath, setQualityPath] = useState("");
  const [edaSettings, setEdaSettings] = useState(defaultEdaSettings);
  const [pipelineOutputResults, setPipelineOutputResults] = useState<
    PipelineOutputResult[]
  >([]);
  const [convertInput, setConvertInput] = useState(""),
    [convertCatalogId, setConvertCatalogId] = useState(""),
    [convertOutput, setConvertOutput] = useState(""),
    [convertDirectory, setConvertDirectory] = useState(false),
    [target, setTarget] = useState("parquet"),
    [compression, setCompression] = useState("zstd"),
    [partitions, setPartitions] = useState(""),
    [conversionRead, setConversionRead] = useState(defaultReadOptions),
    [conversionStarting, setConversionStarting] = useState(false);
  const [project, setProject] = useState<ProjectManifest | null>(null),
    [projectPath, setProjectPath] = useState(""),
    [sourceStates, setSourceStates] = useState<Record<string, string>>({}),
    [preferences, setPreferences] = useState<Preferences>({
      storage_mode: "references",
    });
  const [comparison, setComparison] = useState<ComparisonReport | null>(null),
    [comparisonStarting, setComparisonStarting] = useState(false),
    [comparisonJobId, setComparisonJobId] = useState(""),
    [comparisonError, setComparisonError] = useState<string | null>(null),
    [plan, setPlan] = useState<ExecutionPlan | null>(null),
    [latestRun, setLatestRun] = useState<RunReport | null>(null);
  const comparisonPending = useRef(false);
  const requests = useRef(new Map<string, number>()),
    projectPathRef = useRef(projectPath);
  projectPathRef.current = projectPath;
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const safe = useCallback(
    (action: () => Promise<unknown>) => {
      void action().catch((error) => {
        if (!(error instanceof SupersededRequest)) onError(error);
      });
    },
    [onError],
  );
  const workspacePending = useRef(false);
  const [isWorkspaceActionBusy, setIsWorkspaceBusy] = useState(false);
  const isWorkspaceBusy = isWorkspaceActionBusy || isRestoringProject;
  const [isClosing, setIsClosing] = useState(false);
  const [databaseDialog, setDatabaseDialog] = useState<
    "add" | CatalogEntry | null
  >(null);
  const [databaseMode, setDatabaseMode] = useState<"import" | "quick">(
    "import",
  );
  const databaseSessionUsed = useRef(false);
  const [databaseLastRead, setDatabaseLastRead] = useState<
    Record<string, number>
  >({});
  const [sqlDocumentId, setSqlDocumentId] = useState("");
  const [projectSqlDocumentId, setProjectSqlDocumentId] = useState("");
  const [sqlSchema, setSqlSchema] = useState<SqlSchemaState>({
    status: "idle",
  });
  const [edaNavigation, setEdaNavigation] = useState<EdaNavigation>();
  const closingStatus = useRef<HTMLDivElement>(null);
  const workbenchSurface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (workbenchSurface.current) workbenchSurface.current.inert = isClosing;
    if (isClosing) closingStatus.current?.focus();
  }, [isClosing]);
  const workspaceAction = useCallback(
    async (action: () => Promise<void>) => {
      if (workspacePending.current || startupPending.current) return;
      workspacePending.current = true;
      setIsWorkspaceBusy(true);
      try {
        await action();
      } finally {
        workspacePending.current = false;
        setIsWorkspaceBusy(false);
      }
    },
    [startupPending],
  );
  const chooseDataset = useCallback(
    (destination: "EDA" | "SQL Lab" | "Single file" = "EDA") =>
      workspaceAction(async () => {
        const path = await chooseFile("Open dataset", DATA_EXTENSIONS);
        if (path) setSourceImport({ path, destination });
      }),
    [workspaceAction],
  );
  const addQuickCsv = () =>
    safe(async () => {
      const path = await chooseFile("Add quick CSV source", ["csv"]);
      if (!path) return;
      const existing = catalogRef.current.find((entry) => entry.path === path);
      if (existing) {
        setQuickSourceOpen(false);
        notify({
          type: "info",
          title: "Source already added",
          description: existing.alias,
        });
        return;
      }
      const base = sourceAlias(path);
      let alias = base;
      for (
        let suffix = 2;
        catalogRef.current.some(
          (entry) => entry.alias.toLowerCase() === alias.toLowerCase(),
        );
        suffix++
      )
        alias = `${base}_${suffix}`;
      const entry: CatalogEntry = {
        id: crypto.randomUUID(),
        alias,
        path,
        read_options: defaultReadOptions(),
        fingerprint: null,
      };
      const nextCatalog = [...catalogRef.current, entry];
      catalogRef.current = nextCatalog;
      setCatalog(nextCatalog);
      setTables((current) => [...current, entry.id]);
      setSourceStates((current) => ({ ...current, [entry.id]: "available" }));
      setIsSingleFile(false);
      const currentProject = workspaceProject();
      if (currentProject) {
        await autosave.save({
          ...currentProject,
          catalog: nextCatalog,
          workspace: currentProject.workspace
            ? {
                ...currentProject.workspace,
                tables: [
                  ...new Set([...currentProject.workspace.tables, entry.alias]),
                ],
              }
            : currentProject.workspace,
        });
      }
      setQuickSourceOpen(false);
      notify({
        type: "success",
        title: "Quick source added",
        description: `${alias} is registered. Its data will be read when you use it.`,
      });
    });
  const addSqlQueryFile = () =>
    safe(async () => {
      const path = await chooseFile("Open SQL query file", ["sql"]);
      if (!path) return;
      const query = await native.readSqlFile(path);
      setSql(query);
      setSqlDocumentId("");
      setProjectSqlDocumentId("");
      setPage("SQL Lab");
      setQuickSourceOpen(false);
      notify({
        type: "success",
        title: "SQL query loaded",
        description: `${path.split(/[\\/]/).pop() ?? "Query"} is ready in SQL Lab.`,
      });
    });
  useEffect(() => {
    let disposed = false;
    void native
      .capabilities()
      .then((value) => {
        if (!disposed) setCapabilities(value);
      })
      .catch(onError);
    void native
      .preferences()
      .then((value) => {
        if (!disposed) setPreferences(value);
      })
      .catch(onError);
    return () => {
      disposed = true;
    };
  }, [onError]);
  useEffect(() => {
    if (!project) {
      try {
        writeStandaloneHistory(queryHistory);
      } catch (error) {
        onError(
          new Error(`Query history could not be saved: ${errorMessage(error)}`),
        );
      }
    }
  }, [project, queryHistory, onError]);
  useEffect(() => {
    const next = finishQueryHistory(queryHistoryRef.current, jobs);
    if (next !== queryHistoryRef.current) updateQueryHistory(() => next);
  }, [jobs, queryHistory, updateQueryHistory]);

  const requestOptions = (workflow: Workflow) => {
    const next: ExecutionOptions = {
      ...options,
      source_options: { "*": defaultReadOptions(), ...options.source_options },
      source_snapshots: {},
    };
    if ("path" in workflow) {
      const entry = catalog.find((v) => v.path === workflow.path);
      next.source_options[workflow.path] =
        entry?.read_options ?? defaultReadOptions();
    }
    if (workflow.kind === "validation")
      next.source_options[workflow.dataset_path] =
        catalog.find((v) => v.path === workflow.dataset_path)?.read_options ??
        defaultReadOptions();
    if (workflow.kind === "conversion")
      next.source_options["*"] = conversionRead;
    return next;
  };
  const refreshHistory = (root: string) => {
    if (root)
      safe(async () => {
        const loaded = await native.openProject(root);
        if (projectPathRef.current === root)
          setProject((current) =>
            current ? { ...current, history: loaded.project.history } : current,
          );
      });
  };
  const accept = (
    owner: string,
    job: JobUpdate,
    root: string,
    validationInput?: QualityValidationInput,
  ) => {
    if (job.result == null) {
      notify({
        key: `workflow-${owner}`,
        type: job.status === "failed" ? "error" : "info",
        title:
          job.status === "failed"
            ? "Workflow failed"
            : job.status === "cancelled"
              ? "Workflow cancelled"
              : "Workflow finished",
        description:
          job.error?.message || job.message || `${job.title}: ${job.status}`,
      });
      return;
    }
    const result = decode(job.result, isWorkflowResponse, "workflow result");
    setLatestRun(result.run);
    const cancelled =
      job.status === "cancelled" || result.run.status === "cancelled";
    const failed = !cancelled && (job.status === "failed" || result.failed);
    notify({
      key: `workflow-${owner}`,
      type: cancelled
        ? "info"
        : failed
          ? "error"
          : result.run.warnings.length
            ? "warning"
            : "success",
      title: cancelled
        ? "Workflow cancelled"
        : failed
          ? "Workflow failed"
          : result.run.warnings.length
            ? "Completed with warnings"
            : "Workflow completed",
      description:
        result.run.error?.message ??
        job.error?.message ??
        (result.run.warnings.join(" ") ||
          `${job.title} finished successfully.`),
    });
    const payload = result.result;
    if (payload?.kind === "profile" && owner === "eda") {
      setPlotInput("dataset");
      setEdaSelection(null);
      selectedPlots.clear();
      setActiveId(
        catalogRef.current.find((entry) => entry.path === payload.profile.path)
          ?.id ?? "",
      );
      setProfile(payload.profile);
      eda.adopt(payload.profile.preview);
      setMetadata((current) => ({
        ...current,
        [payload.profile.path]: payload.profile.exact_columns.map((c) => [
          c.name,
          c.data_type,
        ]),
      }));
    }
    if (payload?.kind === "query") {
      sqlSession.adopt(payload.preview);
      setSqlColumns(result.run.result_schema.map(([name]) => name));
    }
    if (payload?.kind === "validation") {
      const workflow = result.run.configuration;
      if (validationInput)
        setQualityRun({
          ...validationInput,
          report: payload.validation.report,
          runId: result.run_id,
        });
      else if (workflow.kind === "validation") {
        const captured = result.run.options.contracts[workflow.rules_path];
        setQualityRun({
          dataPath: workflow.dataset_path,
          path: workflow.rules_path,
          contract: captured ?? { schema: {}, rules: [] },
          contextKnown: !!captured,
          strict: workflow.strict,
          readOptions:
            result.run.options.source_options[workflow.dataset_path] ??
            result.run.options.source_options["*"] ??
            defaultReadOptions(),
          rowLimit: result.run.options.row_limit,
          report: payload.validation.report,
          runId: result.run_id,
        });
      }
    }
    if (payload?.kind === "pipeline") {
      setPipelineOutputResults(
        payload.outputs ?? [
          {
            name: "Output 1",
            output_path: payload.output_path,
            rows: payload.profile.row_count,
            published: !result.failed,
            quality: payload.quality,
          },
        ],
      );
      setPipelineProfile(payload.profile);
      pipelineSession.adopt(payload.profile.preview);
      setPipelineQuality(payload.quality);
    }
    refreshHistory(root);
  };
  const launch = (
    owner: string,
    workflow: Workflow,
    queryHistoryId?: string,
    validationInput?: QualityValidationInput,
  ) =>
    safe(async () => {
      if (owner === "pipeline") setPipelineStarting(true);
      if (owner === "validation") setQualityStarting(true);
      if (owner === "conversion") setConversionStarting(true);
      try {
        const paths =
          "path" in workflow
            ? [workflow.path]
            : workflow.kind === "query"
              ? workflow.request.tables.map((t) => t.path)
              : workflow.kind === "validation"
                ? [workflow.dataset_path]
                : workflow.kind === "pipeline"
                  ? workflow.config.sources.map((t) => t.path)
                  : [];
        if (
          catalog.some(
            (entry) =>
              paths.includes(entry.path) &&
              (sourceStates[entry.id] === "changed" ||
                sourceStates[entry.id] === "missing"),
          )
        )
          throw new Error(
            "Refresh or locate changed sources before running this workflow.",
          );
        const generation = (requests.current.get(owner) ?? 0) + 1;
        requests.current.set(owner, generation);
        const root = projectPath;
        const request: WorkflowRequest = {
          ...workflow,
          options: requestOptions(workflow),
        };
        if (validationInput) {
          request.options = {
            ...request.options,
            row_limit: validationInput.rowLimit,
            source_options: {
              ...request.options.source_options,
              [validationInput.dataPath]: validationInput.readOptions,
            },
            contracts: {
              ...request.options.contracts,
              [validationInput.path]: validationInput.contract,
            },
          };
        }
        const snapshot = workspaceProject();
        if (snapshot) await autosave.save(snapshot);
        await prepareDatabaseSources(paths);
        await run(
          owner,
          async () => {
            const inspected = await native.inspect(request);
            if (requests.current.get(owner) !== generation)
              throw new SupersededRequest();
            setPlan(inspected);
            notify({
              key: `workflow-${owner}`,
              type: "info",
              title: "Workflow queued",
              description:
                "Preflight checks are complete. Your workflow is waiting to run.",
            });
            const id = await native.start(
              request,
              root
                ? { path: root, storage_mode: preferences.storage_mode }
                : undefined,
            );
            if (owner === "pipeline") setPipelineJobId(id);
            if (owner === "validation") setQualityJobId(id);
            if (queryHistoryId)
              updateQueryHistory((history) =>
                history.map((entry) =>
                  entry.id === queryHistoryId
                    ? { ...entry, job_id: id }
                    : entry,
                ),
              );
            return id;
          },
          (job) => {
            try {
              accept(owner, job, root, validationInput);
            } catch (error) {
              onError(error);
            }
          },
        );
      } catch (error) {
        if (queryHistoryId) failQueryAttempt(queryHistoryId, error);
        throw error;
      } finally {
        if (owner === "pipeline") setPipelineStarting(false);
        if (owner === "validation") setQualityStarting(false);
        if (owner === "conversion") setConversionStarting(false);
      }
    });
  const selectSource = (entry: CatalogEntry) => {
    if (
      sourceStates[entry.id] === "changed" ||
      sourceStates[entry.id] === "missing"
    ) {
      notify({
        type: "warning",
        title: "Source unavailable",
        description: "Refresh or locate the source before running it.",
      });
      return;
    }
    for (const owner of [
      "catalog",
      "density",
      "scatter",
      "relationship",
      "plot_selection",
    ]) {
      supersede(owner);
      requests.current.set(owner, (requests.current.get(owner) ?? 0) + 1);
    }
    stopPlotJobs();
    setEdaAll(false);
    setPlotCoverage("sample");
    setPlotInput("dataset");
    setEdaSelection(null);
    selectedPlots.clear();
    setActiveId(entry.id);
    setQualityPath(entry.path);
    if (page !== "EDA") setEdaNavigation({ section: "Overview" });
    setPage("EDA");
    setProfile(null);
    eda.clear();
    launch("eda", { kind: "open_dataset", path: entry.path });
  };
  const addSelection = async (
    destination: SelectionDestination,
    selection: DatasetSelection,
  ) => {
    if (
      selectionPending.current ||
      selectionRegistering ||
      isActive("selection")
    )
      return;
    selectionPending.current = true;
    setSelectionStarting(true);
    const generation = (requests.current.get("selection") ?? 0) + 1;
    requests.current.set("selection", generation);
    const root = projectPath;
    const edaGeneration = requests.current.get("eda");
    try {
      const alias = `${sourceAlias(profile?.path ?? "data")}_${destination}`;
      const output = await saveFile(
        `Add selected data as a ${destination}`,
        `${alias}.parquet`,
        ["parquet"],
      );
      if (!output || requests.current.get("selection") !== generation) return;
      await run(
        "selection",
        () => native.exportSelection(selection, output),
        (job) => {
          setSelectionRegistering(true);
          safe(async () => {
            try {
              if (job.status !== "succeeded") {
                if (job.status === "cancelled") return;
                throw new Error(
                  job.error?.message ??
                    job.message ??
                    "Could not save selected data",
                );
              }
              const source = decode(job.result, isMetadata, "selected dataset");
              const currentCatalog = catalogRef.current;
              const base = sourceAlias(source.path);
              let name = base;
              for (
                let suffix = 2;
                currentCatalog.some(
                  (entry) => entry.alias.toLowerCase() === name.toLowerCase(),
                );
                suffix++
              )
                name = `${base}_${suffix}`;
              const entry: CatalogEntry = {
                id: crypto.randomUUID(),
                alias: name,
                path: source.path,
                fingerprint: source.fingerprint,
                read_options: source.read_options,
              };
              const nextCatalog = [...currentCatalog, entry];
              catalogRef.current = nextCatalog;
              setCatalog(nextCatalog);
              setTables((current) => [...current, entry.id]);
              setMetadata((current) => ({
                ...current,
                [source.path]: source.columns,
              }));
              setQualityPath(source.path);
              setIsSingleFile(false);
              notify({
                type: "success",
                title:
                  destination === "sample" ? "Sample added" : "Source added",
                description: `${name}: ${source.preview.total_rows.toLocaleString()} rows · ${source.columns.length} columns. Available in Pipelines, Data Quality and EDA.`,
              });
              const snapshot = workspaceSnapshot.current;
              if (snapshot?.workspace)
                await autosave.save({
                  ...snapshot,
                  catalog: nextCatalog,
                  workspace: {
                    ...snapshot.workspace,
                    tables: [...snapshot.workspace.tables, entry.alias],
                  },
                });
              if (
                destination === "sample" &&
                requests.current.get("selection") === generation &&
                requests.current.get("eda") === edaGeneration
              ) {
                setEdaAll(false);
                setPlotCoverage("sample");
                setActiveId(entry.id);
                setProfile(null);
                eda.clear();
                setPage("EDA");
                const request: WorkflowRequest = {
                  kind: "open_dataset",
                  path: source.path,
                  options: {
                    ...options,
                    row_limit: null,
                    source_options: {
                      ...options.source_options,
                      [source.path]: source.read_options,
                    },
                  },
                };
                await run(
                  "eda",
                  () =>
                    native.start(
                      request,
                      root
                        ? { path: root, storage_mode: preferences.storage_mode }
                        : undefined,
                    ),
                  (update) => {
                    try {
                      accept("eda", update, root);
                    } catch (error) {
                      onError(error);
                    }
                  },
                );
              }
            } finally {
              setSelectionRegistering(false);
            }
          });
        },
      );
    } finally {
      selectionPending.current = false;
      setSelectionStarting(false);
    }
  };
  const importSource = (alias: string, source: SourceMetadata) =>
    safe(async () => {
      if (!sourceImport) return;
      const { destination } = sourceImport;
      if (
        destination !== "Single file" &&
        catalog.some(
          (entry) => entry.alias.toLowerCase() === alias.toLowerCase(),
        )
      ) {
        notify({
          type: "warning",
          title: "Alias already in use",
          description:
            "That table alias already exists. Choose a unique alias.",
        });
        return;
      }
      const entry: CatalogEntry = {
        id: crypto.randomUUID(),
        alias,
        path: source.path,
        read_options: source.read_options,
        fingerprint: source.fingerprint,
      };
      if (destination === "Single file") {
        await autosave.save();
        if (neuralVisited) await settleNeuralWorkspace();
        restore("", null);
        setIsSingleFile(true);
        setCatalog([entry]);
        setTables([entry.id]);
        setSql(`SELECT * FROM "${entry.alias}" LIMIT 100`);
        setActiveId(entry.id);
        setQualityPath(entry.path);
        setConvertInput(entry.path);
        setConvertCatalogId(entry.id);
        setConversionRead(entry.read_options);
        notify({
          type: "success",
          title: "File opened",
          description: "Your file is ready in a standalone workspace.",
        });
      } else {
        setIsSingleFile(false);
        setCatalog((current) => [...current, entry]);
        setTables((current) => [...current, entry.id]);
      }
      setMetadata((current) => ({ ...current, [source.path]: source.columns }));
      setSourceImport(null);
      if (destination === "Single file") return;
      if (destination === "SQL Lab") {
        setPage("SQL Lab");
        return;
      }
      setActiveId(entry.id);
      setQualityPath(entry.path);
      setEdaNavigation({ section: "Overview" });
      setPage("EDA");
      setEdaAll(false);
      setPlotCoverage("sample");
      setProfile(null);
      eda.clear();
      // The newly imported entry is not in the current render's catalog yet.
      safe(async () => {
        const current = workspaceProject();
        if (current?.workspace)
          await autosave.save({
            ...current,
            catalog: [...current.catalog, entry],
            workspace: {
              ...current.workspace,
              tables: [...current.workspace.tables, entry.alias],
            },
          });
        const root = projectPath,
          request: WorkflowRequest = {
            kind: "open_dataset",
            path: entry.path,
            options: {
              ...options,
              source_options: {
                ...options.source_options,
                [entry.path]: entry.read_options,
              },
            },
          };
        await run(
          "eda",
          async () => {
            setPlan(await native.inspect(request));
            return native.start(
              request,
              root
                ? { path: root, storage_mode: preferences.storage_mode }
                : undefined,
            );
          },
          (job) => {
            try {
              accept("eda", job, root);
            } catch (error) {
              onError(error);
            }
          },
        );
      });
    });
  const removeSource = (entry: CatalogEntry) => {
    setCatalog((current) => current.filter((v) => v.id !== entry.id));
    setTables((current) => current.filter((id) => id !== entry.id));
    if (activeId === entry.id) {
      supersede("eda");
      requests.current.set("eda", (requests.current.get("eda") ?? 0) + 1);
      eda.clear();
      setProfile(null);
      setActiveId("");
    }
  };
  const inspectCatalogSource = (entry: CatalogEntry, refresh = false) =>
    safe(async () => {
      await prepareDatabaseSources([entry.path]);
      const source = await native.inspectSource(entry.path, entry.read_options);
      if (
        !catalogRef.current.some(
          (current) => current.id === entry.id && current.path === entry.path,
        )
      )
        return;
      setMetadata((current) => ({ ...current, [entry.path]: source.columns }));
      if (refresh) {
        setCatalog((current) =>
          current.map((value) =>
            value.id === entry.id
              ? { ...value, fingerprint: source.fingerprint }
              : value,
          ),
        );
        setSourceStates((current) => ({ ...current, [entry.id]: "available" }));
      }
    });
  const locateCatalogSource = (entry: CatalogEntry) =>
    safe(async () => {
      const path = await chooseFile("Locate source", DATA_EXTENSIONS);
      if (!path) return;
      const source = await native.inspectSource(path, entry.read_options);
      if (
        !catalogRef.current.some(
          (current) => current.id === entry.id && current.path === entry.path,
        )
      )
        return;
      setCatalog((current) =>
        current.map((value) =>
          value.id === entry.id
            ? { ...value, path, fingerprint: source.fingerprint }
            : value,
        ),
      );
      setSourceStates((current) => ({ ...current, [entry.id]: "available" }));
      setMetadata((current) => ({ ...current, [path]: source.columns }));
    });
  const runQuery = () => {
    if (
      isActive("query") ||
      queryHistoryRef.current.some((entry) => entry.status === "running")
    )
      return;
    if (!sql.trim()) {
      notify({
        type: "warning",
        title: "Query required",
        description: "Enter a SQL query before running it.",
      });
      return;
    }
    const historyId = recordQueryAttempt(
      sql,
      catalog
        .filter((entry) => tables.includes(entry.id))
        .map((entry) => entry.alias),
    );
    sqlSession.clear();
    launch(
      "query",
      {
        kind: "query",
        request: {
          query: sql,
          tables: catalog
            .filter((e) => tables.includes(e.id))
            .map((e) => ({
              name: e.alias,
              path: e.path,
              read_options: e.read_options,
            })),
          output_path: sqlOutput || null,
        },
      },
      historyId,
    );
  };
  const runEda = (sourceId = activeId) => {
    const source = catalog.find((entry) => entry.id === sourceId);
    if (!source) {
      notify({
        type: "warning",
        title: "Dataset required",
        description: "Choose a dataset before generating a report.",
      });
      return;
    }
    const { report_format, report_directory, plots_directory } = edaSettings;
    launch("eda", {
      kind: "eda",
      path: source.path,
      report_path:
        report_format === "static" && report_directory
          ? `${report_directory}/cassandra-report.html`
          : null,
      interactive_report_path:
        report_format === "interactive" && report_directory
          ? `${report_directory}/cassandra-dashboard.html`
          : null,
      plots_directory,
    });
  };

  const workspaceProject = (): ProjectManifest | null =>
    project
      ? {
          ...project,
          catalog,
          options,
          workspace: {
            query: sql,
            query_history: queryHistoryRef.current,
            tables: catalog
              .filter((e) => tables.includes(e.id))
              .map((e) => e.alias),
            pipeline,
            contract,
            contract_path: contractPath || null,
            eda: edaSettings,
          },
        }
      : null;
  const workspaceSnapshot = useRef<ProjectManifest | null>(null);
  workspaceSnapshot.current = workspaceProject();
  const saveWorkspace = () =>
    workspaceAction(async () => {
      if (project && projectPath) {
        await autosave.save(undefined, true);
        notify({
          type: "success",
          title: "Project saved",
          description: "Your latest project changes have been saved.",
        });
      }
    });
  const invalidateWorkflows = () => {
    for (const owner of [
      "eda",
      "query",
      "pipeline",
      "validation",
      "conversion",
      "comparison",
      "ml_training",
      "catalog",
      "density",
      "scatter",
      "selection",
      "plot_selection",
      "relationship",
      "sql_schema",
    ]) {
      supersede(owner);
      requests.current.set(owner, (requests.current.get(owner) ?? 0) + 1);
    }
  };
  const restore = (root: string, loaded: OpenProject | null) => {
    if (databaseSessionUsed.current) {
      databaseSessionUsed.current = false;
      void native.clearDatabaseSession().catch(onError);
    }
    setSqlDocumentId("");
    setProjectSqlDocumentId("");
    setSqlSchema({ status: "idle" });
    setEdaNavigation(undefined);
    setDatabaseLastRead(
      Object.fromEntries(
        (loaded?.sources ?? []).flatMap((source) =>
          source.last_read_ms === undefined
            ? []
            : [[source.id, source.last_read_ms]],
        ),
      ),
    );
    invalidateWorkflows();
    if (mlVisited) {
      void native.closeMlSession(mlSession).catch(onError);
      setMlVisited(false);
      setMlSession(crypto.randomUUID());
    }
    if (neuralVisited) {
      setNeuralVisited(false);
      setNeuralSession(crypto.randomUUID());
    }
    eda.clear();
    sqlSession.clear();
    pipelineSession.clear();
    setProfile(null);
    setEdaAll(false);
    setCatalogExploration({ status: "idle" });
    setPlotCoverage("sample");
    setPlotDensity({ status: "idle" });
    setPlotScatter({ status: "idle" });
    setPlotRelationship({ status: "idle" });
    setPlotInput("dataset");
    setEdaSelection(null);
    selectedPlots.clear();
    setPipelineProfile(null);
    setPipelineJobId("");
    setQualityRun(null);
    setQualityJobId("");
    setPipelineQuality(null);
    setPipelineOutputResults([]);
    setComparison(null);
    setComparisonJobId("");
    setComparisonError(null);
    setPlan(null);
    setLatestRun(null);
    setMetadata({});
    projectPathRef.current = root;
    setProjectPath(root);
    setProject(loaded?.project ?? null);
    setIsSingleFile(false);
    setCatalog(loaded?.project.catalog ?? []);
    setOptions({
      ...defaultOptions(),
      ...loaded?.project.options,
      source_snapshots: {},
    });
    setActiveId("");
    setSourceStates(
      Object.fromEntries(
        (loaded?.sources ?? []).map((source) => [source.id, source.status]),
      ),
    );
    const workspace = loaded?.project.workspace;
    updateQueryHistory(() =>
      loaded
        ? restoreQueryHistory(workspace?.query_history ?? [])
        : readStandaloneHistory(),
    );
    setSql(workspace?.query ?? "SELECT * FROM data LIMIT 100");
    setSqlOutput("");
    setTables(
      (loaded?.project.catalog ?? [])
        .filter((e) => !workspace || workspace.tables.includes(e.alias))
        .map((e) => e.id),
    );
    setPipeline(workspace?.pipeline ?? defaultPipeline());
    setContract(workspace?.contract ?? { schema: {}, rules: [] });
    setContractPath(workspace?.contract_path ?? "");
    setQualityPath("");
    setEdaSettings(workspace?.eda ?? defaultEdaSettings);
    setConvertInput("");
    setConvertCatalogId("");
    setConvertOutput("");
    setConvertDirectory(false);
    setTarget("parquet");
    setCompression("zstd");
    setPartitions("");
    setConversionRead(defaultReadOptions());
    setExecutionPage(null);
    setPage("Overview");
    clear();
    if (loaded) {
      notify({
        type: "success",
        title: "Project opened",
        description: `${loaded.project.name} is ready to use.`,
      });
      rememberRecentProject(root, loaded.project.name);
    }
  };
  restoreProject.current = restore;
  const settleNeuralWorkspace = async () => {
    await Promise.all([
      settleOwner("neural_training"),
      settleOwner("neural_scoring"),
    ]);
    await neuralNative.close(neuralSession);
  };
  useEffect(() => {
    if (projectPath && project?.name)
      renameRecentProject(projectPath, project.name);
  }, [projectPath, project?.name, renameRecentProject]);
  const newProject = () =>
    safe(() =>
      workspaceAction(async () => {
        const path = await chooseDirectory(
          "Create project in a dedicated folder",
        );
        if (path) {
          await autosave.save();
          const loaded = await native.createProject(
            path,
            path.split(/[\\/]/).pop() || "Cassandra project",
          );
          if (neuralVisited) await settleNeuralWorkspace();
          restore(path, loaded);
        }
      }),
    );
  const openProject = () =>
    safe(() =>
      workspaceAction(async () => {
        const path = await chooseDirectory("Open project folder");
        if (path) {
          await autosave.save();
          const loaded = await native.openProject(path);
          if (neuralVisited) await settleNeuralWorkspace();
          restore(path, loaded);
        }
      }),
    );
  const openRecentProject = (path: string) =>
    safe(() =>
      workspaceAction(async () => {
        await autosave.save();
        const loaded = await native.openProject(path);
        if (neuralVisited) await settleNeuralWorkspace();
        restore(path, loaded);
      }),
    );
  const closeWorkspace = (exit = false) =>
    safe(() =>
      workspaceAction(async () => {
        let saveFinalOutcome = true;
        try {
          await autosave.save();
        } catch (error) {
          onError(error);
          const decision = await native.confirmProjectClose();
          if (decision === "cancel") return;
          if (decision === "save") await autosave.save();
          else saveFinalOutcome = false;
        }
        setIsClosing(true);
        try {
          invalidateWorkflows();
          setSourceImport(null);
          await settleAll();
          if (mlVisited) await native.closeMlSession(mlSession);
          if (neuralVisited) await neuralNative.close(neuralSession);
          if (databaseSessionUsed.current) await native.clearDatabaseSession();
          if (saveFinalOutcome) {
            const outcomes = await Promise.all(
              queryHistoryRef.current
                .filter((entry) => entry.status === "running" && entry.job_id)
                .map((entry) => native.getJob(entry.job_id!)),
            );
            updateQueryHistory((history) =>
              finishQueryHistory(
                history,
                outcomes.filter((job): job is JobUpdate => job != null),
              ),
            );
            const final = workspaceProject();
            if (final) await autosave.save(final);
            else writeStandaloneHistory(queryHistoryRef.current);
          }
          await autosave.drain();
          if (exit) await native.exitApplication();
          else onReset();
        } finally {
          setIsClosing(false);
        }
      }),
    );
  const addProjectSources = (folder: boolean, droppedPaths?: string[]) =>
    safe(() =>
      workspaceAction(async () => {
        if (!projectPath) return;
        let paths: string[];
        if (droppedPaths) {
          paths = droppedPaths;
        } else if (folder) {
          const path = await chooseDirectory("Add datasets from a folder");
          paths = path ? [path] : [];
        } else {
          paths = await chooseDataFiles();
        }
        if (!paths.length) return;
        const discovered = await native.discoverProjectSources(
          projectPath,
          paths,
        );
        const known = catalogRef.current;
        const aliases = new Set(
          known.map((entry) => entry.alias.toLowerCase()),
        );
        const registeredPaths = new Set(known.map((entry) => entry.path));
        const added: CatalogEntry[] = [];
        const documents = [...(project?.sql_documents ?? [])];
        const documentPaths = new Set(
          documents.map((document) => document.path),
        );
        let documentCount = 0;
        for (const fingerprint of discovered) {
          if (/\.sql$/i.test(fingerprint.path)) {
            if (!documentPaths.has(fingerprint.path)) {
              documentPaths.add(fingerprint.path);
              documents.push({
                id: crypto.randomUUID(),
                path: fingerprint.path,
              });
              documentCount += 1;
            }
            continue;
          }
          if (registeredPaths.has(fingerprint.path)) continue;
          const base = sourceAlias(fingerprint.path);
          let alias = base;
          for (let suffix = 2; aliases.has(alias.toLowerCase()); suffix++) {
            alias = `${base}_${suffix}`;
          }
          aliases.add(alias.toLowerCase());
          registeredPaths.add(fingerprint.path);
          added.push({
            id: crypto.randomUUID(),
            alias,
            path: fingerprint.path,
            read_options: defaultReadOptions(),
            fingerprint,
          });
        }
        if (added.length) {
          setCatalog((current) => [...current, ...added]);
          setTables((current) => [
            ...current,
            ...added.map((entry) => entry.id),
          ]);
        }
        if (documentCount)
          setProject(
            (current) => current && { ...current, sql_documents: documents },
          );
        const imported = [
          added.length
            ? `${added.length} data ${added.length === 1 ? "source" : "sources"}`
            : "",
          documentCount
            ? `${documentCount} SQL ${documentCount === 1 ? "document" : "documents"}`
            : "",
        ].filter(Boolean);
        notify({
          type: imported.length ? "success" : "info",
          title: imported.length
            ? "Project sources added"
            : "No new data sources",
          description: imported.length
            ? `Added ${imported.join(" and ")}.`
            : "No new supported files were found in the selected locations.",
        });
      }),
    );
  const runProjectJob: ProjectJob = (kind, start, guard, onStarted) =>
    new Promise((resolve, reject) => {
      void run(
        kind,
        async () => {
          const id = await start();
          onStarted?.(id);
          return id;
        },
        (job) => {
          if (job.kind !== kind || job.status !== "succeeded") {
            reject(
              new Error(
                job.error?.message ??
                  (job.status === "cancelled"
                    ? "Operation cancelled."
                    : "Project operation failed."),
              ),
            );
            return;
          }
          try {
            resolve(decode(job.result, guard, kind));
          } catch (error) {
            reject(error);
          }
        },
      ).catch(reject);
    });
  const openSqlDocument = (id: string, navigate = false) => {
    const root = projectPath;
    setSqlDocumentId(id);
    if (navigate) {
      setPage("EDA");
      setEdaNavigation({ section: "Entity relationships" });
    }
    if (!id) {
      setSqlSchema({ status: "idle" });
      return;
    }
    const generation = (requests.current.get("sql_schema") ?? 0) + 1;
    requests.current.set("sql_schema", generation);
    setSqlSchema({ id, status: "loading", message: "Reading SQL schema…" });
    const current = () =>
      projectPathRef.current === root &&
      requests.current.get("sql_schema") === generation;
    void autosave
      .save()
      .then(() => {
        if (!current()) throw new SupersededRequest();
        return runProjectJob(
          "sql_schema",
          () => native.inspectSqlSchema(root, id),
          isSchemaGraph,
        );
      })
      .then((graph) => {
        if (current()) setSqlSchema({ id, status: "ready", graph });
      })
      .catch((error) => {
        if (current())
          setSqlSchema({ id, status: "error", message: errorMessage(error) });
      });
  };
  const databaseNotice = (
    title: string,
    description: string,
    warnings: string[],
  ) => {
    notify({
      type: warnings.length ? "warning" : "success",
      title,
      description: [description, ...warnings].join(" "),
    });
  };
  const finishDatabaseImport = ({ entries, warnings }: DatabaseImport) => {
    setCatalog((current) => [...current, ...entries]);
    setTables((current) => [...current, ...entries.map((entry) => entry.id)]);
    setDatabaseLastRead((current) => ({
      ...current,
      ...Object.fromEntries(entries.map((entry) => [entry.id, Date.now()])),
    }));
    setDatabaseDialog(null);
    databaseNotice(
      entries.length ? "Database tables imported" : "No new tables",
      entries.length
        ? `Imported ${entries.length} tables.`
        : "Selected tables are already registered.",
      warnings,
    );
  };
  const finishQuickDatabaseAdd = ({ entries, warnings }: DatabaseImport) => {
    const nextCatalog = [...catalogRef.current, ...entries];
    catalogRef.current = nextCatalog;
    setCatalog(nextCatalog);
    setTables((current) => [...current, ...entries.map((entry) => entry.id)]);
    setSourceStates((current) => ({
      ...current,
      ...Object.fromEntries(entries.map((entry) => [entry.id, "available"])),
    }));
    setDatabaseDialog(null);
    setDatabaseMode("import");
    databaseNotice(
      entries.length ? "Quick SQL sources added" : "No new SQL sources",
      entries.length
        ? `Registered ${entries.length} tables. Data loads when you use a table.`
        : "Selected tables are already registered.",
      warnings,
    );
  };
  const finishDatabaseRefresh = (
    entry: CatalogEntry,
    { fingerprint, warnings }: DatabaseRefresh,
  ) => {
    setDatabaseLastRead((current) => ({
      ...current,
      [entry.id]: (fingerprint.modified_nanos ?? Date.now() * 1e6) / 1e6,
    }));
    setSourceStates((current) => ({ ...current, [entry.id]: "available" }));
    setMetadata((current) => {
      const updated = { ...current };
      delete updated[entry.path];
      return updated;
    });
    setCatalogExploration({ status: "idle" });
    setPlotDensity({ status: "idle" });
    setPlotScatter({ status: "idle" });
    setPlotRelationship({ status: "idle" });
    if (activeId === entry.id) {
      eda.clear();
      selectedPlots.clear();
      setEdaSelection(null);
      setProfile(null);
      setActiveId("");
    }
    setDatabaseDialog(null);
    databaseNotice("Database table refreshed", entry.alias, warnings);
  };
  const prepareDatabaseSources = async (paths: string[]) => {
    const root = projectPathRef.current;
    const pending = catalogRef.current.filter(
      (entry) =>
        paths.includes(entry.path) &&
        entry.database?.connected &&
        databaseLastRead[entry.id] === undefined,
    );
    if (!pending.length) return;
    if (!root) throw new Error("Open a project before using SQL sources.");
    const current = workspaceProject();
    if (current) await autosave.save(current);
    for (const entry of pending) {
      const result = await runProjectJob(
        "database_refresh",
        () => native.refreshDatabase(root, entry.id, null, false),
        isDatabaseRefresh,
      );
      setDatabaseLastRead((value) => ({
        ...value,
        [entry.id]:
          (result.fingerprint.modified_nanos ?? Date.now() * 1e6) / 1e6,
      }));
      setSourceStates((value) => ({ ...value, [entry.id]: "available" }));
      if (result.warnings.length)
        databaseNotice("SQL source loaded", entry.alias, result.warnings);
    }
  };
  const showDatabaseDialog = (
    entry: "add" | CatalogEntry,
    mode: "import" | "quick" = "import",
  ) =>
    safe(() =>
      workspaceAction(async () => {
        if (
          jobs.some(
            (job) => job.status === "running" || job.status === "queued",
          )
        ) {
          throw new Error(
            "Wait for active jobs before importing or refreshing database tables.",
          );
        }
        await autosave.save();
        await autosave.drain();
        databaseSessionUsed.current = true;
        setDatabaseMode(mode);
        setDatabaseDialog(entry);
      }),
    );
  const cancelJob = (id: string) =>
    safe(async () => {
      await cancel(id);
      notify({
        type: "info",
        title: "Cancellation requested",
        description: "Waiting for the job's final status.",
      });
    });

  const plotSources =
    plotInput === "selection"
      ? selectionProfile
        ? [selectionSource(selectionProfile)]
        : []
      : edaAll
        ? catalog
        : catalog.filter((entry) => entry.id === activeId);
  const plotOptions = { ...options, row_limit: null, source_snapshots: {} };
  const catalogSignature = JSON.stringify({
    sources: plotSources,
    options: plotOptions,
    coverage: plotCoverage,
  });
  const stopPlotJobs = (densityOnly = false) => {
    for (const job of jobs)
      if (
        (job.status === "running" || job.status === "queued") &&
        [
          "density",
          "plot_density",
          ...(!densityOnly
            ? [
                "relationship",
                "plot_relationship",
                "plot_chart",
                "plot_selection",
                "selection_dataset",
              ]
            : []),
          ...(!densityOnly ? ["scatter", "plot_scatter"] : []),
          ...(densityOnly ? [] : ["catalog", "catalog_exploration"]),
        ].includes(job.kind)
      )
        safe(() => cancel(job.jobId));
  };
  const compareScope = (
    all = edaAll,
    coverage = plotCoverage,
    sourceId = activeId,
    input: PlotInput = plotInput,
    preparedSource?: CatalogEntry,
  ) =>
    safe(async () => {
      const selectedSource =
        catalog.find((entry) => entry.id === sourceId) ?? catalog[0];
      const sources =
        input === "selection"
          ? preparedSource
            ? [preparedSource]
            : plotSources
          : all
            ? catalog
            : selectedSource
              ? [selectedSource]
              : [];
      const signature = JSON.stringify({
        sources,
        options: plotOptions,
        coverage,
      });
      const generation = (requests.current.get("catalog") ?? 0) + 1;
      requests.current.set("catalog", generation);
      supersede("eda");
      requests.current.set("eda", (requests.current.get("eda") ?? 0) + 1);
      supersede("density");
      supersede("scatter");
      supersede("relationship");
      requests.current.set(
        "scatter",
        (requests.current.get("scatter") ?? 0) + 1,
      );
      requests.current.set(
        "density",
        (requests.current.get("density") ?? 0) + 1,
      );
      stopPlotJobs();
      setEdaAll(input === "selection" ? false : all);
      setPlotInput(input);
      setPlotCoverage(coverage);
      if (!all) setActiveId(selectedSource?.id ?? "");
      setPlotDensity({ status: "idle" });
      setPlotScatter({ status: "idle" });
      setPlotRelationship({ status: "idle" });
      setCatalogExploration({ status: "loading" });
      try {
        const current = workspaceProject();
        if (current) await autosave.save(current);
        await prepareDatabaseSources(sources.map((source) => source.path));
        if (requests.current.get("catalog") !== generation) return;
        await run(
          "catalog",
          () => native.exploreCatalog(sources, plotOptions, coverage),
          (job) => {
            try {
              if (job.status !== "succeeded")
                throw new Error(
                  job.error?.message ??
                    (job.status === "cancelled"
                      ? "Catalog comparison cancelled."
                      : "Catalog comparison failed."),
                );
              const report = decode(
                job.result,
                isCatalogExploration,
                "catalog comparison",
              );
              setCatalogExploration({ status: "ready", report, signature });
              notify({
                key: "plot-scope",
                type: report.failures.length ? "warning" : "success",
                title: `${coverage === "full" ? "Full-data" : "Sample"} plots ready`,
                description: `Charts prepared for ${report.datasets.length} datasets.${report.failures.length ? ` ${report.failures.length} sources could not be included.` : ""}`,
              });
            } catch (error) {
              setCatalogExploration({
                status: "error",
                message: errorMessage(error),
              });
              onError(error);
            }
          },
        );
      } catch (error) {
        if (requests.current.get("catalog") !== generation) return;
        setCatalogExploration({
          status: "error",
          message: errorMessage(error),
        });
        throw error;
      }
    });
  const requestPlotDensity = (x: string, y: string) =>
    safe(async () => {
      const generation = (requests.current.get("density") ?? 0) + 1;
      requests.current.set("density", generation);
      stopPlotJobs(true);
      setPlotDensity({ status: "loading", x, y });
      try {
        await autosave.save();
        if (requests.current.get("density") !== generation) return;
        await run(
          "density",
          () => native.plotDensity(plotSources, plotOptions, x, y),
          (job) => {
            try {
              if (job.status !== "succeeded")
                throw new Error(
                  job.error?.message ??
                    (job.status === "cancelled"
                      ? "Full density cancelled."
                      : "Full density failed."),
                );
              setPlotDensity({
                status: "ready",
                report: decode(job.result, isPlotDensity, "plot density"),
                signature: catalogSignature,
              });
            } catch (error) {
              setPlotDensity({ status: "error", message: errorMessage(error) });
              onError(error);
            }
          },
        );
      } catch (error) {
        if (requests.current.get("density") !== generation) return;
        setPlotDensity({ status: "error", message: errorMessage(error) });
        throw error;
      }
    });

  const requestPlotScatter = (x: string, y: string, sourceIds: string[]) =>
    safe(async () => {
      const generation = (requests.current.get("scatter") ?? 0) + 1;
      requests.current.set("scatter", generation);
      supersede("scatter");
      for (const job of jobs)
        if (
          (job.status === "running" || job.status === "queued") &&
          ["scatter", "plot_scatter"].includes(job.kind)
        )
          safe(() => cancel(job.jobId));
      const key = scatterKey(x, y, plotCoverage, sourceIds);
      setPlotScatter({ status: "loading", key });
      try {
        const sources = sourceIds.map((id) =>
          plotSources.find((source) => source.id === id),
        );
        if (sources.some((source) => !source))
          throw new Error(
            "The selected dataset is no longer available. Reopen it before plotting.",
          );
        const selected = sources.filter(
          (source): source is CatalogEntry => source !== undefined,
        );
        await autosave.save();
        if (requests.current.get("scatter") !== generation) return;
        await run(
          "scatter",
          () => native.plotScatter(selected, plotOptions, x, y, plotCoverage),
          (job) => {
            try {
              if (job.status !== "succeeded")
                throw new Error(
                  job.error?.message ??
                    (job.status === "cancelled"
                      ? "Scatter plot cancelled."
                      : "Scatter plot failed."),
                );
              const report = decode(job.result, isPlotScatter, "scatter plot");
              if (
                report.x !== x ||
                report.y !== y ||
                report.coverage !== plotCoverage
              )
                throw new Error(
                  "Scatter plot does not match the requested features.",
                );
              setPlotScatter({
                status: "ready",
                key,
                signature: catalogSignature,
                report,
              });
            } catch (error) {
              setPlotScatter({
                status: "error",
                key,
                message: errorMessage(error),
              });
              onError(error);
            }
          },
        );
      } catch (error) {
        if (requests.current.get("scatter") !== generation) return;
        setPlotScatter({ status: "error", key, message: errorMessage(error) });
        throw error;
      }
    });

  const prepareSelectedScope = (coverage = plotCoverage) => {
    if (!currentPlotSelection) return;
    stopPlotJobs();
    for (const owner of ["catalog", "density", "scatter", "relationship"]) {
      supersede(owner);
      requests.current.set(owner, (requests.current.get(owner) ?? 0) + 1);
    }
    setPlotInput("selection");
    setEdaAll(false);
    setPlotCoverage(coverage);
    setPlotDensity({ status: "idle" });
    setPlotScatter({ status: "idle" });
    setPlotRelationship({ status: "idle" });
    setCatalogExploration({ status: "idle" });
    selectedPlots.prepare(currentPlotSelection, (_profile, source) => {
      if (coverage === "full")
        compareScope(false, coverage, activeId, "selection", source);
    });
  };
  const choosePlotInput = (input: PlotInput) => {
    if (input === "selection") {
      prepareSelectedScope();
      return;
    }
    stopPlotJobs();
    for (const owner of ["catalog", "density", "scatter", "relationship"]) {
      supersede(owner);
      requests.current.set(owner, (requests.current.get(owner) ?? 0) + 1);
    }
    selectedPlots.clear();
    setPlotInput("dataset");
    setPlotDensity({ status: "idle" });
    setPlotScatter({ status: "idle" });
    setPlotRelationship({ status: "idle" });
    if (plotCoverage === "full" || edaAll)
      compareScope(edaAll, plotCoverage, activeId, "dataset");
    else setCatalogExploration({ status: "idle" });
  };
  const requestPlotRelationship = (
    kind: RelationshipKind,
    features: string[],
    sourceIds: string[],
  ) =>
    safe(async () => {
      const key = JSON.stringify({ kind, features, sourceIds });
      const generation = (requests.current.get("relationship") ?? 0) + 1;
      requests.current.set("relationship", generation);
      supersede("relationship");
      for (const job of jobs)
        if (
          ["relationship", "plot_relationship"].includes(job.kind) &&
          ["running", "queued"].includes(job.status)
        )
          safe(() => cancel(job.jobId));
      setPlotRelationship({ status: "loading", key });
      try {
        const sources = sourceIds.map((id) =>
          plotSources.find((source) => source.id === id),
        );
        if (sources.some((source) => !source))
          throw new Error("The plot dataset is no longer available");
        const selected = sources.filter(
          (source): source is CatalogEntry => source !== undefined,
        );
        await run(
          "relationship",
          () => native.plotRelationship(selected, plotOptions, kind, features),
          (job) => {
            try {
              if (job.status !== "succeeded")
                throw new Error(
                  job.error?.message ??
                    job.message ??
                    "Relationship plot was cancelled",
                );
              const report = decode(
                job.result,
                isPlotRelationship,
                "relationship plot",
              );
              if (
                report.kind !== kind ||
                JSON.stringify(report.features) !== JSON.stringify(features)
              )
                throw new Error(
                  "Relationship plot does not match the requested features",
                );
              setPlotRelationship({
                status: "ready",
                key,
                report,
                signature: catalogSignature,
              });
            } catch (error) {
              setPlotRelationship({
                status: "error",
                key,
                message: errorMessage(error),
              });
              onError(error);
            }
          },
        );
      } catch (error) {
        if (requests.current.get("relationship") !== generation) return;
        setPlotRelationship({
          status: "error",
          key,
          message: errorMessage(error),
        });
        throw error;
      }
    });

  const [executionPage, setExecutionPage] = useState<Page | null>(null);
  const trainingStorage = project?.storage_mode ?? preferences.storage_mode;
  const mlScope = useMemo<MlScope>(
    () =>
      projectPath
        ? { kind: "project", path: projectPath, storage_mode: trainingStorage }
        : { kind: "session", id: mlSession },
    [mlSession, trainingStorage, projectPath],
  );
  const neuralScope = useMemo<NeuralScope>(
    () =>
      projectPath
        ? { kind: "project", path: projectPath, storage_mode: trainingStorage }
        : { kind: "session", id: neuralSession },
    [neuralSession, projectPath, trainingStorage],
  );
  const isTrainingPage =
    page === "Machine Learning" || page === "Neural Network Lab";
  const isWorkflowPage =
    page !== "Overview" && page !== "EDA" && page !== "SQL Lab";
  const isProjectPage = project !== null && page === "Overview";
  const isViewportPage = page !== "Overview" || isProjectPage;
  const showExecution = isWorkflowPage && executionPage === page;
  const workspaceStart = (
    <WorkspaceStart
      busy={isWorkspaceBusy}
      compact={project !== null || catalog.length > 0}
      onNew={newProject}
      onOpen={openProject}
      onSingle={() => safe(() => chooseDataset("Single file"))}
      recentProjects={recentProjects}
      onRecent={openRecentProject}
      openingProject={isRestoringProject ? startupProject : null}
      onSkipStartup={skipStartup}
    />
  );
  const sourceCatalogProps = {
    entries: catalog,
    sourceStates,
    metadata,
    onExplore: selectSource,
    onInspect: inspectCatalogSource,
    onLocate: locateCatalogSource,
    onRemove: removeSource,
    onRefreshDatabase: showDatabaseDialog,
    databaseLastRead,
  };
  const sourceCatalog = <SourceCatalog {...sourceCatalogProps} />;
  const projectConfiguration = project && (
    <ProjectPage
      key={projectPath}
      busy={isWorkspaceBusy}
      sources={<SourceCatalog {...sourceCatalogProps} compact />}
      sourceCount={catalog.length}
      workspaceActions={
        <WorkspaceStart
          inline
          busy={isWorkspaceBusy}
          onNew={newProject}
          onOpen={openProject}
          onSingle={() => safe(() => chooseDataset("Single file"))}
        />
      }
      onAddFiles={() => addProjectSources(false)}
      onAddFolder={() => addProjectSources(true)}
      onAddDatabase={() => showDatabaseDialog("add")}
      sqlDocumentActions={
        !!project.sql_documents?.length && (
          <div className="project-sql-documents">
            <select
              aria-label="Project SQL document"
              value={projectSqlDocumentId || project.sql_documents[0].id}
              onChange={(event) => setProjectSqlDocumentId(event.target.value)}
            >
              {project.sql_documents.map((document) => (
                <option value={document.id} key={document.id}>
                  {document.path.split(/[\\/]/).pop()}
                </option>
              ))}
            </select>
            <button
              className="button secondary small"
              onClick={() =>
                openSqlDocument(
                  projectSqlDocumentId || project.sql_documents?.[0]?.id || "",
                  true,
                )
              }
            >
              View diagram
            </button>
            <button
              className="button secondary small"
              aria-label="Remove SQL document"
              onClick={() => {
                const id =
                  projectSqlDocumentId || project.sql_documents?.[0]?.id;
                setProject(
                  (current) =>
                    current && {
                      ...current,
                      sql_documents: current.sql_documents?.filter(
                        (document) => document.id !== id,
                      ),
                    },
                );
                setProjectSqlDocumentId("");
                if (sqlDocumentId === id) {
                  requests.current.set(
                    "sql_schema",
                    (requests.current.get("sql_schema") ?? 0) + 1,
                  );
                  setSqlDocumentId("");
                  setSqlSchema({ status: "idle" });
                }
              }}
            >
              Remove
            </button>
          </div>
        )
      }
      onDropSources={(paths) => addProjectSources(false, paths)}
      onError={onError}
      executionSettings={
        <ExecutionControls
          embedded
          options={options}
          onChange={setOptions}
          capabilities={capabilities}
          onError={onError}
        />
      }
      edaSettings={edaSettings}
      onEdaSettings={setEdaSettings}
      onChooseOutput={(kind) =>
        safe(() =>
          workspaceAction(async () => {
            const path = await chooseDirectory(
              kind === "report_directory"
                ? "Choose report output folder"
                : "Choose chart output folder",
            );
            if (path)
              setEdaSettings((current) => ({ ...current, [kind]: path }));
          }),
        )
      }
      onConfigure={setPage}
      project={project}
      path={projectPath}
      preferences={preferences}
      onPreferences={(value) =>
        safe(async () => {
          await native.savePreferences(value);
          setPreferences(value);
          notify({
            type: "success",
            title: "Preferences saved",
            description: "Your default project storage setting has been saved.",
          });
        })
      }
      onProject={setProject}
      onSave={() => safe(saveWorkspace)}
      onReplayRun={(id) =>
        safe(async () => {
          const previous = project?.history.find((h) => h.run.run_id === id);
          if (!previous) return;
          const owner =
            previous.run.workflow === "open_dataset" ||
            previous.run.workflow === "eda"
              ? "eda"
              : previous.run.workflow;
          const workflow = previous.run.configuration;
          const historyId =
            workflow.kind === "query"
              ? recordQueryAttempt(
                  workflow.request.query,
                  workflow.request.tables.map((table) => table.name),
                )
              : undefined;
          try {
            const current = workspaceProject();
            if (current) await autosave.save(current);
            await run(
              owner,
              async () => {
                const jobId = await native.replayRun(projectPath, id);
                if (owner === "validation") setQualityJobId(jobId);
                if (historyId)
                  updateQueryHistory((history) =>
                    history.map((entry) =>
                      entry.id === historyId
                        ? { ...entry, job_id: jobId }
                        : entry,
                    ),
                  );
                return jobId;
              },
              (job) => {
                try {
                  accept(owner, job, projectPath);
                } catch (error) {
                  onError(error);
                }
              },
            );
          } catch (error) {
            if (historyId) failQueryAttempt(historyId, error);
            throw error;
          }
        })
      }
      onDeleteRun={(id) =>
        safe(async () => {
          await native.deleteRun(projectPath, id);
          refreshHistory(projectPath);
        })
      }
      currentQuery={sql}
      currentTables={catalog
        .filter((e) => tables.includes(e.id))
        .map((e) => e.alias)}
      currentPipeline={pipeline}
      currentContract={contract}
      onLoadQuery={(query, aliases) => {
        setSql(query);
        setTables(
          catalog.filter((e) => aliases.includes(e.alias)).map((e) => e.id),
        );
        setPage("SQL Lab");
      }}
      onLoadPipeline={(value) => {
        setPipeline(value);
        setPage("Pipelines");
      }}
      onLoadContract={(value) => {
        setContract(value);
        setContractPath("");
        setPage("Data Quality");
      }}
    />
  );
  const currentProject = workspaceProject();
  const autosave = useProjectAutosave(
    projectPath,
    currentProject,
    JSON.stringify([
      page,
      catalog,
      tables,
      options,
      edaSettings,
      queryHistory,
      project ? { ...project, history: [], workspace: null } : null,
    ]),
  );
  const saveNotificationPath = useRef(projectPath);
  const {
    status: autosaveStatus,
    error: autosaveError,
    save: retryAutosave,
  } = autosave;
  useEffect(() => {
    const sameProject = saveNotificationPath.current === projectPath;
    saveNotificationPath.current = projectPath;
    if (!sameProject || !projectPath || autosaveStatus !== "error") {
      dismiss("autosave");
      return;
    }
    notify({
      type: "error",
      key: "autosave",
      title: "Autosave failed",
      description: autosaveError ?? "Your latest changes could not be saved.",
      action: {
        label: "Retry save",
        onClick: () => safe(() => retryAutosave()),
      },
    });
  }, [
    projectPath,
    autosaveStatus,
    autosaveError,
    retryAutosave,
    notify,
    dismiss,
    safe,
  ]);
  const fileMenuState: FileMenuState = {
    hasProject: project !== null,
    hasWorkspace: project !== null || catalog.length > 0,
    busy:
      isWorkspaceBusy ||
      sourceImport !== null ||
      databaseDialog !== null ||
      quickSourceOpen,
  };
  const handleFileAction = (action: FileMenuAction) => {
    if (startupPending.current && action === "exit") skipStartup();
    if (
      workspacePending.current ||
      startupPending.current ||
      sourceImport ||
      databaseDialog ||
      quickSourceOpen
    )
      return;
    switch (action) {
      case "new_project":
        newProject();
        break;
      case "open_project":
        openProject();
        break;
      case "open_file":
        safe(() => chooseDataset(page === "SQL Lab" ? "SQL Lab" : "EDA"));
        break;
      case "save_project":
        safe(saveWorkspace);
        break;
      case "close_project":
        if (project || catalog.length) closeWorkspace();
        break;
      case "exit":
        closeWorkspace(true);
        break;
    }
  };
  useFileMenu(fileMenuState, handleFileAction, onError);
  return (
    <div
      className={`desktop-window${usesCustomMenu ? " custom-menu-window" : ""}`}
    >
      {usesCustomMenu && (
        <FileMenu {...fileMenuState} onAction={handleFileAction} />
      )}
      <div
        aria-busy={isClosing}
        ref={workbenchSurface}
        className={`app-shell${isProjectPage ? " project-shell" : page === "EDA" ? " eda-shell" : page === "SQL Lab" ? " sql-shell" : isWorkflowPage ? " workflow-shell" : ""}`}
      >
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-mark">
              <Activity size={19} />
            </div>
            <div>
              <strong>Cassandra</strong>
              <small>DATA WORKBENCH</small>
            </div>
          </div>
          <button
            className="new-dataset"
            disabled={isRestoringProject}
            onClick={() => setQuickSourceOpen(true)}
          >
            <Database size={16} />
            Add quick source
          </button>
          <nav>
            {navigation.map(({ page: destination, icon: Icon }) => (
              <button
                key={destination}
                className={`nav-item ${page === destination ? "selected" : ""}`}
                disabled={isRestoringProject}
                onClick={() => {
                  if (destination === "EDA" && page !== "EDA")
                    setEdaNavigation({ section: "Overview" });
                  if (destination === "Machine Learning") setMlVisited(true);
                  if (destination === "Neural Network Lab")
                    setNeuralVisited(true);
                  setPage(destination);
                }}
              >
                <Icon size={17} />
                {destination}
              </button>
            ))}
          </nav>
          <div className="sidebar-spacer" />
          <div className="workspace-card">
            <strong>
              {project?.name ??
                (isSingleFile ? "Single file" : "Local workspace")}
            </strong>
            <p>Files stay on this device</p>
            <small>{catalog.length} registered sources</small>
          </div>
        </aside>
        <main className="main-area">
          <header className="topbar">
            <strong>{page}</strong>
            <div className="workflow-header-actions">
              {isWorkflowPage && page !== "Record" && !isTrainingPage && (
                <button
                  className="button secondary small"
                  aria-pressed={showExecution}
                  onClick={() => setExecutionPage(showExecution ? null : page)}
                >
                  Execution
                </button>
              )}
              <span className="local-pill">Rust · Polars · Local only</span>
            </div>
          </header>
          <div
            className={
              isProjectPage
                ? "page-content project-page-content"
                : page === "EDA"
                  ? "page-content eda-page-content"
                  : page === "SQL Lab"
                    ? "page-content sql-page-content"
                    : isWorkflowPage
                      ? "page-content workflow-page-content"
                      : `page-content${!project && !catalog.length ? " welcome-page-content" : ""}`
            }
          >
            {neuralVisited && (
              <div
                className="neural-page-container"
                hidden={page !== "Neural Network Lab"}
              >
                <NeuralPage
                  key={neuralSession}
                  catalog={catalog}
                  scope={neuralScope}
                  disabled={isWorkspaceBusy}
                  prepareSource={(entry) =>
                    prepareDatabaseSources([entry.path])
                  }
                  runJob={(start, accept) =>
                    run(
                      "neural_training",
                      async () => {
                        const current = workspaceProject();
                        if (current) await autosave.save(current);
                        return start();
                      },
                      accept,
                    )
                  }
                  runScoringJob={(start, accept) =>
                    run(
                      "neural_scoring",
                      async () => {
                        const current = workspaceProject();
                        if (current) await autosave.save(current);
                        return start();
                      },
                      accept,
                    )
                  }
                />
              </div>
            )}
            {mlVisited && (
              <div
                className="ml-page-container"
                hidden={page !== "Machine Learning"}
              >
                <MlPage
                  key={mlSession}
                  catalog={catalog}
                  sourceStates={sourceStates}
                  prepareSources={(entries) =>
                    prepareDatabaseSources(entries.map((entry) => entry.path))
                  }
                  scope={mlScope}
                  jobs={jobs}
                  disabled={isWorkspaceBusy}
                  runJob={(start, accept) =>
                    run(
                      "ml_training",
                      async () => {
                        const current = workspaceProject();
                        if (current) await autosave.save(current);
                        return start();
                      },
                      accept,
                    )
                  }
                />
              </div>
            )}
            {page === "Overview" && !project && workspaceStart}
            {page === "Overview" &&
              (projectConfiguration ??
                (catalog.length > 0 && (
                  <section
                    className="panel workspace-panel"
                    aria-label={
                      isSingleFile ? "Single file workflow" : "Dataset catalog"
                    }
                  >
                    <h2>
                      {isSingleFile ? "Explore your file" : "Dataset catalog"}
                    </h2>
                    {isSingleFile && (
                      <p>
                        Select the dataset to open its profile in EDA, or
                        continue in another workflow.
                      </p>
                    )}
                    {sourceCatalog}
                    <div className="toolbar">
                      <button
                        className="button secondary"
                        onClick={() => setPage("SQL Lab")}
                      >
                        Open SQL Lab
                      </button>
                      <button
                        className="button secondary"
                        onClick={() => setPage("Data Quality")}
                      >
                        Check data quality
                      </button>
                      <button
                        className="button secondary"
                        onClick={() => setPage("Convert")}
                      >
                        Convert a file
                      </button>
                    </div>
                    <ExecutionControls
                      options={options}
                      onChange={setOptions}
                      capabilities={capabilities}
                      onError={onError}
                    />
                  </section>
                )))}
            {page === "EDA" && (
              <EdaPage
                schemaPanel={
                  project ? (
                    <EntityRelationships
                      documents={project.sql_documents ?? []}
                      activeId={sqlDocumentId}
                      state={sqlSchema}
                      onSelect={openSqlDocument}
                    />
                  ) : undefined
                }
                navigation={edaNavigation}
                profile={profile}
                currentSelection={currentPlotSelection}
                onSelectionChange={setEdaSelection}
                plotInput={plotInput}
                onPlotInput={choosePlotInput}
                plotProfile={
                  plotInput === "selection" ? selectionProfile : undefined
                }
                plotSource={
                  plotInput === "selection" && selectionProfile
                    ? selectionSource(selectionProfile)
                    : undefined
                }
                plotsLoading={plotInput === "selection" && !selectionProfile}
                plotStatus={
                  plotInput === "selection" &&
                  selectedPlots.state.status === "error"
                    ? selectedPlots.state.message
                    : plotInput === "selection" &&
                        selectedPlots.state.status !== "loading" &&
                        !selectionProfile
                      ? currentPlotSelection
                        ? "Selection changed. Refresh selection to prepare its plots."
                        : "Select a cell range in Data preview to prepare its plots."
                      : undefined
                }
                relationship={
                  plotRelationship.status === "ready" &&
                  plotRelationship.signature !== catalogSignature
                    ? { status: "idle" }
                    : plotRelationship
                }
                onRelationship={requestPlotRelationship}
                chartContext={{ sources: plotSources, options: plotOptions }}
                sources={catalog}
                activeSourceId={edaAll ? ALL_DATASETS : activeId}
                sourceStates={sourceStates}
                onSelectSource={(id) => {
                  if (id === ALL_DATASETS) {
                    selectedPlots.clear();
                    setPlotInput("dataset");
                    compareScope(true, plotCoverage, activeId, "dataset");
                    return;
                  }
                  const source = catalog.find((entry) => entry.id === id);
                  if (source) {
                    if (plotCoverage === "full") {
                      selectedPlots.clear();
                      setPlotInput("dataset");
                      compareScope(false, "full", id, "dataset");
                    } else {
                      stopPlotJobs();
                      selectSource(source);
                    }
                  }
                }}
                busy={
                  isActive(edaAll ? "catalog" : "eda") ||
                  isActive("plot_selection") ||
                  (plotInput === "selection" &&
                    selectedPlots.state.status === "loading")
                }
                catalogState={
                  catalogExploration.status === "ready" &&
                  catalogExploration.signature !== catalogSignature
                    ? { status: "idle" }
                    : catalogExploration
                }
                onCompareAll={() =>
                  plotInput === "selection"
                    ? prepareSelectedScope()
                    : compareScope()
                }
                coverage={plotCoverage}
                onCoverage={(coverage) => {
                  if (plotInput === "selection") {
                    prepareSelectedScope(coverage);
                    return;
                  }
                  if (coverage === "full" || edaAll)
                    compareScope(edaAll, coverage);
                  else {
                    stopPlotJobs();
                    supersede("catalog");
                    supersede("density");
                    supersede("scatter");
                    requests.current.set(
                      "scatter",
                      (requests.current.get("scatter") ?? 0) + 1,
                    );
                    setPlotScatter({ status: "idle" });
                    requests.current.set(
                      "density",
                      (requests.current.get("density") ?? 0) + 1,
                    );
                    requests.current.set(
                      "catalog",
                      (requests.current.get("catalog") ?? 0) + 1,
                    );
                    setPlotCoverage("sample");
                    const source = catalog.find(
                      (entry) => entry.id === activeId,
                    );
                    if (source && profile?.path !== source.path)
                      selectSource(source);
                  }
                }}
                density={
                  plotDensity.status === "ready" &&
                  plotDensity.signature !== catalogSignature
                    ? { status: "idle" }
                    : plotDensity
                }
                onDensity={requestPlotDensity}
                scatter={
                  plotScatter.status === "ready" &&
                  plotScatter.signature !== catalogSignature
                    ? { status: "idle" }
                    : plotScatter
                }
                onScatter={requestPlotScatter}
                onAddSelection={addSelection}
                selectionBusy={
                  selectionStarting ||
                  selectionRegistering ||
                  isActive("selection")
                }
                onOpen={chooseDataset}
                onError={onError}
                jobs={jobs}
                onCancel={cancelJob}
              />
            )}
            {page === "SQL Lab" && (
              <SqlPage
                sql={sql}
                setSql={setSql}
                history={queryHistory}
                onLoadHistory={(entry) => {
                  setSql(entry.query);
                  setTables(
                    catalog
                      .filter((source) => entry.tables.includes(source.alias))
                      .map((source) => source.id),
                  );
                  const missing = entry.tables.filter(
                    (alias) =>
                      !catalog.some((source) => source.alias === alias),
                  );
                  notify({
                    type: missing.length ? "warning" : "info",
                    title: missing.length
                      ? "Missing query tables"
                      : "Query loaded",
                    description: missing.length
                      ? `Add these tables before running the query: ${missing.join(", ")}.`
                      : "The saved SQL is ready in the editor.",
                  });
                }}
                onClearHistory={() => updateQueryHistory(() => [])}
                output={sqlOutput}
                onChoose={() => safe(() => chooseDataset("SQL Lab"))}
                onChooseOutput={() =>
                  safe(async () => {
                    const path = await saveFile(
                      "Export query results",
                      "query-results.csv",
                      ["csv", "parquet", "ipc"],
                    );
                    if (path) setSqlOutput(path);
                  })
                }
                onClearOutput={() => setSqlOutput("")}
                onRun={runQuery}
                onClear={() => {
                  supersede("query");
                  requests.current.set(
                    "query",
                    (requests.current.get("query") ?? 0) + 1,
                  );
                  sqlSession.clear();
                }}
                busy={
                  isActive("query") ||
                  queryHistory.some((entry) => entry.status === "running")
                }
                preview={sqlSession.preview}
                resultColumns={sqlColumns.length ? sqlColumns : undefined}
                sources={catalog}
                attached={tables}
                onAttached={setTables}
                schemas={metadata}
                sourceStates={sourceStates}
                onInspect={inspectCatalogSource}
                onRefresh={(entry) => inspectCatalogSource(entry, true)}
                onLocate={locateCatalogSource}
                onRemove={removeSource}
                settings={
                  <ExecutionControls
                    embedded
                    options={options}
                    onChange={setOptions}
                    capabilities={capabilities}
                    onError={onError}
                  />
                }
                plan={plan}
                latestRun={latestRun}
                jobs={jobs}
                onCancel={cancelJob}
              />
            )}
            {isWorkflowPage && !isTrainingPage && (
              <div
                className="workflow-stack workflow-main"
                hidden={showExecution}
                key={page}
              >
                {page === "Data Quality" && (
                  <>
                    <QualityPage
                      datasetPicker={
                        <label>
                          Catalog dataset
                          <select
                            value={qualityPath}
                            onChange={(e) => setQualityPath(e.target.value)}
                          >
                            <option value="">Choose a source</option>
                            {catalog.map((entry) => (
                              <option key={entry.id} value={entry.path}>
                                {entry.alias}
                              </option>
                            ))}
                          </select>
                        </label>
                      }
                      key={projectPath}
                      contract={contract}
                      contractRoot={
                        projectPath || qualityPath.replace(/[^\\/]+$/, "")
                      }
                      onChange={setContract}
                      path={contractPath}
                      onPath={setContractPath}
                      dataPath={qualityPath}
                      onChooseData={() =>
                        safe(async () => {
                          const path = await chooseFile(
                            "Choose validation dataset",
                            DATA_EXTENSIONS,
                          );
                          if (path) setQualityPath(path);
                        })
                      }
                      onRun={(input) =>
                        launch(
                          "validation",
                          {
                            kind: "validation",
                            dataset_path: input.dataPath,
                            rules_path: input.path,
                            strict: input.strict,
                          },
                          undefined,
                          input,
                        )
                      }
                      lastRun={qualityRun}
                      readOptions={
                        catalog.find((entry) => entry.path === qualityPath)
                          ?.read_options ?? defaultReadOptions()
                      }
                      rowLimit={options.row_limit}
                      job={jobs.find((job) => job.jobId === qualityJobId)}
                      busy={qualityStarting || isActive("validation")}
                      onCancel={cancelJob}
                      onError={onError}
                    />
                  </>
                )}
                {page === "Pipelines" && (
                  <>
                    <PipelinePage
                      catalog={catalog}
                      sourceStates={sourceStates}
                      key={projectPath}
                      pipeline={pipeline}
                      job={jobs.find((job) => job.jobId === pipelineJobId)}
                      busy={pipelineStarting || isActive("pipeline")}
                      onCancel={cancelJob}
                      onChange={setPipeline}
                      onError={onError}
                      onSaved={(path) =>
                        notify({
                          type: "success",
                          title: "Pipeline saved",
                          description: `Saved pipeline to ${path}.`,
                        })
                      }
                      results={
                        <WorkflowTabs
                          label="Pipeline result sections"
                          tabs={[
                            {
                              name: "Outputs",
                              content: (
                                <PipelineOutputResults
                                  outputs={pipelineOutputResults}
                                />
                              ),
                            },
                            {
                              name: "Preview",
                              content: pipelineSession.preview ? (
                                <PagedDataTable
                                  key={pipelineSession.preview.dataset_id}
                                  preview={pipelineSession.preview}
                                  loading={pipelineSession.busy}
                                  onPage={(offset) =>
                                    safe(() => pipelineSession.page(offset))
                                  }
                                  columnsPerPage={6}
                                />
                              ) : (
                                <p>Run the pipeline to preview its output.</p>
                              ),
                            },
                            {
                              name: "Profile",
                              content: pipelineProfile ? (
                                <ProfileSummary profile={pipelineProfile} />
                              ) : (
                                <p>No output profile available.</p>
                              ),
                            },
                            {
                              name: "Quality gate",
                              content: (
                                <PipelineOutputQuality
                                  outputs={pipelineOutputResults}
                                  fallback={pipelineQuality}
                                  renderReport={(report) => (
                                    <QualityResults report={report} />
                                  )}
                                />
                              ),
                            },
                          ]}
                        />
                      }
                      onRun={() => {
                        if (
                          !pipeline.sources.length ||
                          !(pipeline.outputs?.length
                            ? pipeline.outputs[0].path
                            : pipeline.sink.path)
                        ) {
                          notify({
                            type: "warning",
                            title: "Pipeline setup incomplete",
                            description:
                              "Add data sources and an output path before running the pipeline.",
                          });
                          return;
                        }
                        launch("pipeline", {
                          kind: "pipeline",
                          config: pipeline,
                        });
                      }}
                    />
                  </>
                )}
                {page === "Convert" && (
                  <>
                    <ConvertPage
                      catalogPicker={
                        catalog.length > 0 && (
                          <label className="convert-field-label">
                            Catalog source
                            <select
                              aria-label="Conversion catalog source"
                              disabled={
                                conversionStarting || isActive("conversion")
                              }
                              value={
                                catalog.some(
                                  (entry) => entry.id === convertCatalogId,
                                )
                                  ? convertCatalogId
                                  : ""
                              }
                              onChange={(event) => {
                                const source = catalog.find(
                                  (entry) => entry.id === event.target.value,
                                );
                                setConvertCatalogId(source?.id ?? "");
                                setConvertInput(source?.path ?? "");
                                if (source)
                                  setConversionRead(source.read_options);
                              }}
                            >
                              <option value="">Choose a catalog source</option>
                              {catalog.map((entry) => (
                                <option
                                  key={entry.id}
                                  value={entry.id}
                                  disabled={
                                    sourceStates[entry.id] === "missing" ||
                                    sourceStates[entry.id] === "changed"
                                  }
                                >
                                  {entry.alias}
                                </option>
                              ))}
                            </select>
                          </label>
                        )
                      }
                      reports={
                        <EdaReports
                          sources={catalog}
                          activeId={activeId}
                          sourceStates={sourceStates}
                          reportChoice={edaSettings.report_format}
                          setReportChoice={(value) =>
                            setEdaSettings((current) => ({
                              ...current,
                              report_format:
                                value === "static" ? "static" : "interactive",
                            }))
                          }
                          reportDirectory={edaSettings.report_directory ?? ""}
                          setReportDirectory={(path) =>
                            setEdaSettings((current) => ({
                              ...current,
                              report_directory: path || null,
                            }))
                          }
                          plotDirectory={edaSettings.plots_directory ?? ""}
                          setPlotDirectory={(path) =>
                            setEdaSettings((current) => ({
                              ...current,
                              plots_directory: path || null,
                            }))
                          }
                          busy={isActive("eda")}
                          onRun={runEda}
                          onError={onError}
                        />
                      }
                      readOptions={conversionRead}
                      onReadOptions={setConversionRead}
                      busy={conversionStarting || isActive("conversion")}
                      onRecord={() => setPage("Record")}
                      input={convertInput}
                      output={convertOutput}
                      directory={convertDirectory}
                      setDirectory={(value) => {
                        setConvertDirectory(value);
                        setConvertCatalogId("");
                        setConvertInput("");
                        setConvertOutput("");
                      }}
                      target={target}
                      setTarget={(value) => {
                        setTarget(value);
                        setConvertOutput("");
                      }}
                      compression={compression}
                      setCompression={setCompression}
                      partitions={partitions}
                      setPartitions={(value) => {
                        if (
                          !convertDirectory &&
                          !!partitions.trim() !== !!value.trim()
                        )
                          setConvertOutput("");
                        setPartitions(value);
                      }}
                      onInput={() =>
                        safe(async () => {
                          const path = convertDirectory
                            ? await chooseDirectory("Choose input directory")
                            : await chooseFile(
                                "Choose input dataset",
                                DATA_EXTENSIONS,
                              );
                          if (path) {
                            setConvertCatalogId("");
                            setConvertInput(path);
                          }
                        })
                      }
                      onOutput={() =>
                        safe(async () => {
                          const path =
                            convertDirectory ||
                            (target === "parquet" && partitions.trim())
                              ? await chooseDirectory(
                                  "Choose dedicated output directory",
                                )
                              : await saveFile(
                                  "Converted dataset",
                                  `converted.${target}`,
                                );
                          if (path) setConvertOutput(path);
                        })
                      }
                      onRun={() => {
                        if (!convertInput || !convertOutput) {
                          notify({
                            type: "warning",
                            title: "Conversion setup incomplete",
                            description:
                              "Choose input and output paths before converting.",
                          });
                          return;
                        }
                        launch("conversion", {
                          kind: "conversion",
                          request: {
                            input: convertInput,
                            output: convertOutput,
                            target,
                            compression,
                            partition_by: (target === "parquet"
                              ? partitions
                              : ""
                            )
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean),
                          },
                        });
                      }}
                    />
                  </>
                )}
                {page === "Compare" && (
                  <ComparisonPage
                    catalog={catalog}
                    project={project}
                    projectPath={projectPath}
                    report={comparison}
                    sourceStates={sourceStates}
                    busy={comparisonStarting || isActive("comparison")}
                    job={jobs.find((job) => job.jobId === comparisonJobId)}
                    error={comparisonError}
                    onCancel={cancelJob}
                    onChooseFile={(side) =>
                      chooseFile(`Choose ${side} dataset`, DATA_EXTENSIONS)
                    }
                    onRun={(left: ComparisonInput, right: ComparisonInput) => {
                      if (comparisonPending.current || isActive("comparison"))
                        return;
                      comparisonPending.current = true;
                      setComparisonStarting(true);
                      setComparisonError(null);
                      const comparisonOptions = options;
                      const generation =
                        (requests.current.get("comparison") ?? 0) + 1;
                      requests.current.set("comparison", generation);
                      safe(async () => {
                        try {
                          const current = workspaceProject();
                          if (current) await autosave.save(current);
                          await prepareDatabaseSources(
                            [left, right].flatMap((input) =>
                              input.kind === "source" ? [input.path] : [],
                            ),
                          );
                          if (requests.current.get("comparison") !== generation)
                            throw new SupersededRequest();
                          await run(
                            "comparison",
                            async () => {
                              const id = await native.compare({
                                left,
                                right,
                                options: comparisonOptions,
                              });
                              if (
                                requests.current.get("comparison") ===
                                generation
                              )
                                setComparisonJobId(id);
                              return id;
                            },
                            (job) => {
                              try {
                                if (job.status === "cancelled") return;
                                if (job.result == null)
                                  throw new Error(
                                    job.error?.message ?? "Comparison failed",
                                  );
                                setComparison(
                                  decode(
                                    job.result,
                                    isComparison,
                                    "comparison",
                                  ),
                                );
                                notify({
                                  type: "success",
                                  title: "Comparison completed",
                                  description:
                                    "Dataset differences are ready to review.",
                                });
                              } catch (error) {
                                setComparisonError(errorMessage(error));
                                onError(error);
                              }
                            },
                          );
                        } catch (error) {
                          if (!(error instanceof SupersededRequest))
                            setComparisonError(errorMessage(error));
                          throw error;
                        } finally {
                          comparisonPending.current = false;
                          setComparisonStarting(false);
                        }
                      });
                    }}
                  />
                )}
                {page === "Record" && (
                  <RecordPage
                    settings={
                      <ExecutionControls
                        embedded
                        options={options}
                        onChange={setOptions}
                        capabilities={capabilities}
                        onError={onError}
                      />
                    }
                    plan={plan}
                    latestRun={latestRun}
                    jobs={jobs}
                    onCancel={cancelJob}
                  />
                )}
              </div>
            )}
            {showExecution && (
              <WorkflowTabs
                label="Execution sections"
                tabs={["Jobs", "Settings", "Preflight", "Last run"].map(
                  (view) => ({
                    name: view,
                    content: (
                      <ExecutionSummary
                        view={view}
                        plan={plan}
                        latestRun={latestRun}
                        jobs={jobs}
                        onCancel={cancelJob}
                        settings={
                          <ExecutionControls
                            embedded
                            options={options}
                            onChange={setOptions}
                            capabilities={capabilities}
                            onError={onError}
                          />
                        }
                      />
                    ),
                  }),
                )}
              />
            )}
            {!isViewportPage && plan && (
              <details className="panel workspace-panel">
                <summary>
                  Latest preflight · {plan.resolved_mode} ·{" "}
                  {plan.input_bytes.toLocaleString()} source bytes
                </summary>
                <p>
                  Estimated expanded bytes:{" "}
                  {plan.estimated_expanded_bytes.toLocaleString()} · Additional
                  passes: {plan.additional_passes}
                </p>
                {plan.warnings.map((w) => (
                  <p key={w}>{w}</p>
                ))}
                <p>{plan.global_operations.join(", ")}</p>
              </details>
            )}
            {!isViewportPage && latestRun && <RunDetails run={latestRun} />}
            {!isViewportPage && <JobCenter jobs={jobs} onCancel={cancelJob} />}
          </div>
        </main>
        {sourceImport && (
          <ImportSource
            key={sourceImport.path}
            path={sourceImport.path}
            actionLabel={
              sourceImport.destination === "SQL Lab"
                ? "Import table"
                : sourceImport.destination === "Single file"
                  ? "Open file"
                  : "Import and profile"
            }
            onImport={importSource}
            onClose={() => setSourceImport(null)}
          />
        )}
        {quickSourceOpen && (
          <QuickSourceDialog
            canConnectDatabase={Boolean(projectPath)}
            onCsv={addQuickCsv}
            onSqlFile={addSqlQueryFile}
            onSqlDatabase={() => {
              setQuickSourceOpen(false);
              showDatabaseDialog("add", "quick");
            }}
            onClose={() => setQuickSourceOpen(false)}
          />
        )}
        {databaseDialog && (
          <DatabaseDialog
            path={projectPath}
            source={databaseDialog === "add" ? null : databaseDialog}
            mode={databaseMode}
            run={runProjectJob}
            cancel={cancel}
            onImport={finishDatabaseImport}
            onQuickAdd={finishQuickDatabaseAdd}
            onRefresh={(result) => {
              if (databaseDialog !== "add")
                finishDatabaseRefresh(databaseDialog, result);
            }}
            onClose={() => setDatabaseDialog(null)}
          />
        )}
      </div>
      {!isClosing && (
        <Notifications items={notifications} onDismiss={dismiss} />
      )}
      {isClosing && (
        <div
          className="workspace-closing"
          role="status"
          tabIndex={-1}
          ref={closingStatus}
        >
          Closing workspace. Waiting for background work to finish…
        </div>
      )}
    </div>
  );
}
