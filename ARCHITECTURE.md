# Cassandra Architecture and Development Guide

## Purpose and sources of truth

Cassandra is a local data exploration and engineering application with a shared
Rust/Polars library, a CLI, and a Tauri 2 desktop application using React and
TypeScript. Its desktop frontend uses native IPC for files and database sources.
PostgreSQL connections run in Rust. `Cassandra.py` and `requirements.txt`
belong to a separate legacy Python edition.

This document distinguishes **current implementation**, **target architecture**,
and **known debt**. Inspect the implementation and manifests before changing a
workflow. When code and documentation disagree, identify the discrepancy,
preserve observable contracts, and update the affected documentation with the
change. `GUI_PLAN.md` and `UPGRADE_PLAN.md` provide historical design context.

The development skills in `.agents/skills/cassandra-backend/` and
`.agents/skills/cassandra-frontend/` describe implementation practices. This
document owns shared architecture and integration contracts.

## Current implementation

### Components and dependencies

```mermaid
flowchart LR
    UI["React UI, state, and IPC calls"] --> Tauri["Tauri commands and jobs"]
    CLI["Clap CLI"] --> App["CassandraApp use cases and sessions"]
    Tauri --> App
    CLI -->|"EDA and legacy paths"| Engines["Core, EDA, and DE engines"]
    App --> Engines
    Tauri -->|"pipeline serialization and writes"| Files[("Local files")]
    Engines --> Files
```

| Location | Current responsibility |
| --- | --- |
| `src/lib.rs` | Exports shared Rust modules for CLI and desktop |
| `src/app.rs` | `CassandraApp`, DTOs, sessions, profiling, previews, workflow orchestration, conversion |
| `src/app/v2.rs` | Versioned workflows/results, disk sessions, execution reports and publication orchestration |
| `src/app/selection.rs`, `contracts.rs`, `relationships.rs`, `scatter.rs`, `chart.rs` | Typed subset ownership/export, contract discovery and bounded native chart rendering |
| `src/execution/` | Execution policy, incremental sources, batch folds, external sorted runs, hybrid profiles, staging and SQL preflight |
| `src/main.rs` | Clap arguments, subcommands, terminal presentation, exit codes, legacy EDA |
| `src/core/` | Format detection, eager loading, lazy scans, schema, error definitions |
| `src/eda/` | Statistics, overview, Plotters PNG charts, static and interactive HTML reports |
| `src/engine/` | SQL, quality contracts, pipeline operations, writers and partitioned sinks |
| `src/tests/` | EDA/DE suites, including functions called by CLI `--run-tests` |
| `apps/desktop/src-tauri/src/main.rs` | Command registration, native state, IPC mapping, pipeline read/write commands |
| `apps/desktop/src-tauri/src/file_menu.rs` | Platform File menu, action events, availability and unsaved-project dialog |
| `apps/desktop/src-tauri/src/jobs.rs` | Worker threads, job records/events, structured errors, cancellation tokens |
| `apps/desktop/src/main.tsx` | React bootstrap; `app`, `features` and `shared` own composition, screens and typed native integration |
| `apps/desktop/src/styles.css` | Current application styles |
| `apps/desktop/src-tauri/capabilities/` | Window/plugin permissions; CSP is in `tauri.conf.json` |

The root package is a library and CLI binary (Rust edition 2024). The desktop
Rust crate (edition 2021) depends on the library by path. They have separate Cargo
manifests, not a Cargo workspace: root checks do not check the desktop crate.
The frontend uses React 18, strict TypeScript, Vite, React Flow, and Tauri API/dialog
packages. Read manifests and lockfiles for exact dependency versions.

### Workflows and compatibility

- **CLI:** `cassandra <file> [legacy flags]` and `eda`, `query`, `validate`,
  `pipeline`, and `convert` remain supported. `--run-tests` runs built-in suites.
  Query, validation, pipeline, and conversion call `CassandraApp`; dedicated and
  legacy EDA still orchestrate core/EDA modules directly.
- **Desktop:** Overview, EDA, SQL Lab, Data Quality, Pipelines, and Convert use
  native dialogs and Rust commands. The GUI does not launch CLI subprocesses.
  EDA owns a fixed desktop viewport with four Overview cards and two full-height
  Explore cards: Distributions and Relationships. Overview's Data preview card
  pages every row and schema column and supports rectangular cell selection by
  mouse drag, Shift extension, keyboard navigation and row/column headers. It expands
  in place without remounting, retaining its range and page; Escape restores the cards
  and toggle focus. Dragging at the table edges advances bounded pages. The preview's
  context menu replaces the browser menu with Add as a source and Add as a sample;
  these actions save a new typed Parquet subset and register it in the catalog.
  Right-click preserves an existing range when inside it and selects a single cell
  when outside it. Shift+F10 and the context-menu key open the same keyboard-accessible menu;
  samples also open in EDA unless the user has since selected another dataset.
  These subsets are available to Data Quality and Pipelines in projects and standalone
  workspaces. Row identities belong to the retained snapshot, independently of plot
  sampling and truncated display strings. Report/chart export lives in
  Convert. Convert is the penultimate menu item, followed by Record for execution settings,
  jobs, preflight and retained run reports. Its four cards are visible together
  in a fixed 2×2 grid. Jobs shows a paged list sized to the available card height,
  with active work first, per-job status/messages and inline cancellation.
  Its feature owns card styles, chart selectors and execution presentation.
  Exact full-data counts stay separate from sampled statistics;
  catalog selection and execution controls do not add panels below the workspace.
  EDA's All selection compares catalog sources without joining their rows. Source
  failures remain visible alongside successful datasets; plot and feature paging
  bounds the comparison view. Plot data selects Sample or All (every source row)
  for every chart. Plot input selects the dataset/catalog or the current Data preview
  cell range. Selection plots retain a temporary typed snapshot without saving a
  user file or adding a catalog source; returning to Data preview retains the range.
  Each Explore card offers Configure chart in a modal popup with a separate draft,
  keyboard focus containment, Escape/Cancel and focus restoration. Applying replaces
  the quick controls with a compact summary; resetting restores them. Numeric XY
  charts accept up to 12 labelled, independently visible series, shared or separate
  X columns, bubble size and line/bar aggregation (sum, mean, min, max, count).
  Distribution and multivariate views accept selected column lists. Comparisons
  overlay compatible series or page up to four panels inside the card; feature
  groups retain two to four columns so the final pairplot group remains valid.
  SQL Lab also owns a fixed desktop viewport: a catalog/execution side panel and
  a query editor above the results. SQL imports register and attach tables without
  opening an EDA session. SQL results scroll vertically and horizontally with
  virtualized rows/columns and bounded native reads, including columns beyond the
  first 100 in the initial preview. Query run metadata retains the complete schema.
  Long SQL text is paged using measured wrapping, preserving the
  complete source for execution, selection, clipboard operations and undo/redo.
  Data Quality, Pipelines, Convert, and Compare also fit the
  desktop viewport. Pipelines uses a contextual workspace: a source/operation
  toolbox, a selectable and rearrangeable canvas or paged recipe, a collapsible
  settings inspector, and a dock for the last run's preview, profile and quality
  report. Connect/Prepare/Review/Output shortcuts allow free navigation; local
  validation explains incomplete setup before execution. New visual flows use
  one source selected from the loaded catalog or a native file dialog, retaining
  its read settings. There is no joins editor; imported joins remain intact in advanced
  JSON and appear as preserved imported configuration in the flow. Feature-local
  components own pipeline settings, operations, presentation and validation;
  application composition retains result sessions and job ownership.
  The graph supports inline node forms, insertion/removal of shared and branch
  steps, creation of outputs and validated connections. Connections reorder a
  shared recipe or choose an output's shared prefix; cross-branch cycles are not
  accepted. Shared-step edits preserve output attachments. The paged recipe and
  inspector remain alternative editors for the same configuration and undo history.
  Data Quality uses a column-oriented desktop workspace with a paged column
  browser, a bounded source preview, checks and expected schema, and a collapsible
  editor/evidence area. Catalog contract discovers valid YAML/YML contracts below
  the project root (or source folder in standalone mode), excluding hidden/build/run
  artifacts and symlinks. Users can refresh this list or import another file through
  the native chooser. Source inspection returns a self-contained first-100-row
  preview; its synthetic ID is not a retained dataset session. Save & validate
  persists the contract before launching with an explicit contract/read-options
  snapshot. Reports retain dataset, contract, coverage and run identity; obsolete
  settings and unmatched rule results are labelled separately. Strict failures
  retain their evidence, and native jobs are correlated by ID, including replays.
  Convert presents four feature-local cards in a fixed 2×2 grid: file conversion,
  read options, output formats, and report/chart export. Cards expand in place
  without remounting their controls; Escape restores the four-card view and focus.
  Long content scrolls inside each card. Conversion actions remain visible during
  setup, are disabled through preflight/execution, and link to Record for progress.
  Partitioned Parquet uses a directory destination; changing between a single file
  and partitioned output clears the destination so it can be chosen again.
  Compare is a single desktop workspace with a reference/current source strip,
  an impact summary, a searchable paged column browser, schema changes and a
  linked evidence inspector. All modules remain visible together. Sources may be
  catalog entries, native file selections or retained saved profiles. Source read
  options are independent; saved profiles keep their recorded coverage. Exact
  profile metrics are labelled separately from sampled cardinality, histograms,
  category counts and KS distance; no significance threshold is introduced.
  Reports retain their source identities when controls change or a subsequent
  comparison fails or is cancelled. Comparison starts and cancellation follow
  native job IDs; the application retains ownership across page changes.
  Other workflow tabs divide forms and results; collection and
  table pagers keep large configurations and reports accessible at the
  minimum window size. The Execution view retains jobs, settings, preflight
  and the latest run. SQL and advanced JSON share the paged text editor.
  Global notices use a bounded, translucent toast stack fixed to the bottom-right
  corner without changing page geometry. Each notification has a title,
  description and dismissal control. Informational notices expire with hover,
  focus and background-window pauses; errors remain dismissible and autosave
  failures retain Retry save. Routine autosave is silent. Field validation and
  retained report warnings remain in their corresponding controls/reports.
  Application startup reopens the last successfully created/opened project once.
  The three most recent project folders, names and last-opened timestamps persist
  in local webview storage under `cassandra.recent-projects.v1`; Windows path variants
  are deduplicated. Opening a recent entry uses the normal project restoration path
  without a folder dialog. The empty Overview lists these three projects and keeps
  create/open/single-file actions. Standalone files are not project history entries.
  Startup reads are shared across StrictMode effect replays; pending restoration
  disables workspace changes, can be skipped and cannot override a later manual
  open. Failed restoration returns to the welcome screen with an error and leaves
  recent entries available. Closing a workspace returns to Overview without
  reopening it; only a new application mount triggers automatic restoration.
  An active project replaces the welcome hero with a fixed single-page
  workspace in Overview. There is no separate Projects navigation entry.
  A compact header and settings strip
  expose project name and storage choices. A two-column grid holds source import
  and the dataset/schema selector on the left, with analysis settings and a
  bounded configuration/run library on the right. Schemas and saved collections
  page in place; run details open in a bounded dialog with keyboard focus containment.
  The project canvas has no page or panel scroll at the minimum desktop size.
  Folder imports register the supported files discovered in the folder tree at
  import time. Standalone files use a separate workspace without project history.
  The centered Project data drop area accepts native file/folder drops within its
  bounds (accounting for display scaling), using the same discovery and duplicate
  handling as the file/folder dialogs.
  Add database discovers PostgreSQL databases and tables or opens a SQLite file
  read-only. Rust stages selected tables as Parquet and publishes them as normal
  catalog sources. Connected sources use the last local copy and refresh on
  demand in the same path. Add quick source can register CSV paths without
  inspection, attach PostgreSQL/SQLite table references without copying rows,
  and load a selected `.sql` query into SQL Lab. An attached database table is
  staged as Parquet on first use; the initial attachment only saves its
  connection and table metadata. PostgreSQL passwords are session-scoped unless the
  user chooses to save them in the system credential store. The project
  manifest contains connection metadata and no passwords.
  Project `.sql` documents are registered separately from datasets. EDA's Entity
  relationships tab visualizes declared table and key metadata extracted in Rust
  from PostgreSQL and SQLite text scripts. Scripts are parsed without execution.
  The File menu contains actions for creating/opening a project, opening a file,
  saving, closing the workspace and exiting. Windows and Linux render the bar
  and dropdown in React using the application palette; macOS keeps its system
  menu. Native actions route through `cassandra://file-menu`. The themed menu
  and webview keyboard shortcuts use
  the same handlers. Closing a workspace saves the project automatically, offers
  Save/Discard/Cancel if saving fails, settles pending jobs and remounts the workbench at
  Overview. Preview owners release their sessions during unmount.
- **Engines:** Polars provides tabular operations and SQL, Calamine reads Excel,
  and Plotters renders PNG charts. Reuse loaders and `SinkEngine`. SQL exports
  CSV, IPC, or Parquet. Pipelines output Parquet; conversion supports directory
  trees, compression, and Hive-style Parquet partitions.
- **Validation:** reports retain rule and schema outcomes. Contract violations set
  `ValidationResult.failed` only in strict mode. The CLI maps this to exit status
  1. A strict desktop validation failure marks the job `failed` but retains its
  result report.

### IPC contracts

| Commands | Contract |
| --- | --- |
| `start_open_dataset`, `start_eda`, `start_query`, `start_validation`, `start_pipeline`, `start_conversion` | Return a job ID; updates arrive on `cassandra://job` |
| `get_preview` | Session ID, offset, limit to bounded `DataPreview` |
| `get_selection_preview` | Session ID, row offset/limit and requested column names to bounded `DataPreview`; can page beyond the normal preview's first 100 columns |
| `start_export_selection` | `selection: { dataset_id, rows: null or zero-based indices, row_range?: { start, end }, columns }` and output path to a `selection` job returning `SourceMetadata`. The optional zero-based, end-exclusive range cannot be combined with indices. Null rows without a range means all loaded rows; at most 50,000 individual indices, deduplicated in source order. Contiguous grid selections use lazy slicing. Writes a new Parquet file without replacing existing files; cancellation before publication leaves no output |
| `start_selection_dataset` | The same selection DTO to a `selection_dataset` job returning a retained temporary `DatasetProfileV2` for plotting; its path is the owned Parquet snapshot, released with `close_dataset` |
| `close_dataset` | Releases a dataset/query-result frame from the session store |
| `get_job`, `cancel_job` | Read latest update or request cooperative cancellation |
| `configure_file_menu`, `confirm_project_close`, `exit_application` | Synchronize File menu availability, choose how to handle unsaved project changes, and exit after workspace cleanup |
| `read_pipeline`, `write_pipeline` | Load/save the existing pipeline configuration |
| `discover_project_sources` | Project folder and selected absolute file or folder paths to source fingerprints. Skips the project's manifest and run/snapshot artifacts |
| `start_database_discovery`, `start_database_import`, `start_database_attach`, `start_database_refresh` | Native jobs for read-only metadata discovery, staged Parquet import, metadata-only registration of connected table references, and refresh/materialization of an existing connected source |
| `read_sql_file` | Read a user-selected `.sql` query file up to 10 MiB into SQL Lab |
| `forget_database_password`, `clear_database_session` | Remove a connection password from the system store or clear in-memory database credentials |
| `start_sql_schema` | Project path and registered SQL document ID to a job returning declared tables, columns, keys and analysis warnings |
| `discover_quality_contracts` | Absolute project/source folder to recursively discovered valid YAML/YML quality contract paths; skips hidden, build and run folders and symlinks |
| `create_project`, `open_project`, `save_project`, `start_project_workflow`, `replay_project_run`, `delete_project_run` | Project manifest, catalog, workspace settings and run history |
| `get_backend_capabilities`, `inspect_workflow_v2`, `start_workflow_v2`, `get_run_report` | Additive backend v2 capabilities, preflight, job start and retained run report; consumed by all six desktop workflows |
| `start_catalog_exploration` | Catalog sources, execution options and `coverage: sample/full` to a job containing plot DTOs and per-source failures; all temporary dataset sessions are closed before delivery |
| `start_plot_density` | Sources and two numeric feature names to a job containing exact full-data 40×40 density grids, finite pair counts and per-source failures |
| `start_scatter_plot` | Up to six sources, numeric X/Y features, coverage and execution options to a Rust-rendered 960×600 PNG, per-source row/point counts and failures |
| `start_relationship_plot` | Up to six sources, relationship kind (`scatter`, `bubble`, `pairplot`, `parallel`, `sequence`), one to four numeric features and execution options to an all-row 960×600 PNG, counts and per-source failures |
| `start_chart_plot` | `ChartRequest` with one to six sources, one to twelve labelled numeric X/Y series (optional bubble size), scatter/line/bar/bubble kind, aggregation, coverage and execution options to a `plot_chart` job. Returns a 960×600 PNG, per-series mark counts, colors and partial failures; no dataset session is created |

Command names use `snake_case`. Top-level JavaScript argument keys use Tauri's
default `camelCase`, such as `datasetId`, `datasetPath`, and `rulesPath`. Nested
application DTOs retain Serde field names such as `dataset_id`, `output_path`,
and `partition_by`. `JobUpdate` and `IpcError` use Serde `camelCase`, including
`jobId`. Conversion job results use `filesConverted` and `outputPath`. Do not
apply a global casing conversion.

`IpcError` contains `code`, `message`, and `recoverable`. `JobUpdate` contains
`jobId`, `kind`, `title`, `status`, `stage`, `message`, `error`, and `result`.
Optional Rust fields normally serialize as JSON `null`. Statuses are `queued`,
`running`, `succeeded`, `failed`, and `cancelled`; stage is a separate field.
Results vary by job kind. JSON values and manually mirrored TypeScript types
currently form part of this boundary. The frontend bridge in `shared/native` validates incoming jobs and workflow DTOs at runtime.

Update producers, consumers, examples, and relevant checks together when changing
a command, DTO, error, or event. Preserve serialized names unless the requested
change includes a deliberate compatibility migration.

### Dataset and job lifecycle

```mermaid
sequenceDiagram
    actor User
    participant UI as React
    participant IPC as Tauri and JobManager
    participant App as CassandraApp
    participant Engine as Polars and files
    User->>UI: Select dataset and start work
    UI->>IPC: start_open_dataset(path)
    IPC-->>UI: Job ID
    IPC->>App: Worker loads and profiles dataset
    App->>Engine: Load DataFrame and compute profile
    Engine-->>App: Data and statistics
    App-->>IPC: Session ID, summary, bounded preview
    IPC-->>UI: Terminal job update
    UI->>IPC: get_preview(datasetId, offset, limit)
    IPC->>App: Read bounded page
    App-->>IPC: DataPreview
    IPC-->>UI: DataPreview
    opt Long operation is active
        UI->>IPC: cancel_job(jobId)
        IPC-->>App: Flag checked at supported boundaries
        App-->>IPC: Result or cancellation error after current operation
        IPC-->>UI: Terminal update
    end
    UI->>IPC: close_dataset(datasetId)
    IPC->>App: Remove cached frame
```

Events can arrive before the start command's promise resolves. Correlate by job
ID and reconcile with `get_job` when necessary. A start command returns an ID,
not a completed workflow result. Failed validation jobs can retain useful reports.

`CassandraApp` stores v1 frames and v2 disk-session handles in process-local maps
shared through `Arc<Mutex<_>>`. V2 handles retain an owned temporary workspace;
preview clones a handle under a short lock and scans only the requested page.
Opening datasets, SQL results, and pipeline results can create sessions. Callers
own releasing unused sessions, including superseded results. Closing a session
removes its frame entry; job records can still retain result DTOs. Process exit
releases process-local state.
Selection exports and temporary plot selections pin their dataset snapshot before
queue admission; changing the active EDA dataset can release its UI session while
queued work safely finishes. Temporary plot sessions have a separate UI owner;
superseded or abandoned results are closed, including late job completions.

`JobManager` admits a bounded FIFO queue, starts a native thread per admitted job,
and gates expensive work with one active permit by default. Startup settings
configure active/waiting limits. Waiting threads do not execute data engines.
It retains the latest update and the last 100 terminal jobs; v2 retains the last
100 run reports independently. Cancellation
sets a flag and cannot interrupt an active Polars call. EDA, pipelines, and
conversion check selected internal boundaries. Dataset opening checks before/after
loading and removes its session on cancellation. Query and validation currently
check before execution, so a late request can still be followed by success.
Cancellation does not imply rollback of completed writes.

V2 checks cancellation between batches/phases and before publication. Successful
terminal results remain successful if cancellation arrives after completion.
Worker creation failures become terminal failures; panics in native workers are
converted to failed outcomes. Useful strict validation/pipeline reports remain
in the v2 result envelope. V1 materialized-profile APIs reject sources above the
automatic threshold and direct callers to v2 rather than inventing exact fields
from sampled metrics.

### Lazy execution, memory, and previews

`scan_file` builds lazy readers for CSV/TSV, Parquet, IPC, and NDJSON where
supported. Standard JSON and Excel are loaded eagerly before conversion to a
lazy frame. SQL builds a lazy plan but collects its result. Dataset profiling,
EDA, quality checks, v1 pipeline transformations, and v1 conversion materialize
frames. Using a scanner alone does not establish out-of-core execution.

V2 adds `ExecutionOptions` (`auto`, `in_memory`, `chunked`), default batch size
65,536, and an independent optional first-N row limit. Auto chooses chunked when
source totals or known expanded sizes exceed decimal 1 GB. JSON/modern Excel are
normalized incrementally with a complete schema. CSV inference uses bounded
complete-record windows with Polars, merges a complete schema, and normalizes
those windows to a temporary Parquet snapshot before lazy execution, avoiding
whole-input inference retention and mapping the raw CSV into memory. NDJSON
infers its complete schema through a bounded BufReader before supplying it to
the lazy scan. `fold_batches` uses Polars' streaming callback sink without concatenating
the output. Query results and profiles retain Parquet snapshots in disk sessions.

V2 exact pipeline statistics use external sorted runs for medians, quantiles,
mode and first-occurrence deduplication. Joins remain one global Polars plan and
use its streaming/OOC support. SQL preflight inspects typed plans and rejects
unsupported materializing expressions in chunked mode. It does not claim that
every Polars SQL expression is supported out of core.

V2 profiles carry exact full-data counts and numeric accumulators separately
from `sample_profile`, whose metrics all describe only its bounded reservoir.
The reservoir has seed 42, at most 50,000 rows and 64 MiB estimated retained
values; byte-based admission can affect sampling of very wide rows. Preview
paging remains independent of that sample.

Sample exploration retains at most 300 aligned observations across the first 32
numeric features, including when the reservoir has more than 5,000 rows. Numeric
and category distributions, correlation matrices, scatter/bubble plots, pairplots,
parallel coordinates and retained-sample sequences use these bounded DTOs. Sample
sequence order is not source-row order or time.

Full exploration ignores a first-N row limit and processes each source sequentially.
It reuses the normalized v2 snapshot, folds all finite observations into 32-bin
histograms and pairwise Welford correlations (first 32 numeric features), and uses
external sorted runs for exact quantiles and top frequencies without retaining a
full-cardinality map. Full density folds every source row into a 40×40 grid for the
requested pair. It never substitutes sampled points for an All plot. Relationships
also rasterizes every finite observation for scatter, bubble, pairplot, parallel
coordinates and source-order row sequences in Rust. Feature-grid views page four
features at a time. Binned density/CDF/violin geometry remains
an aggregate representation. Full processing can take longer and is cooperatively
cancellable at batch and external-sort boundaries. DataFrames and disk sessions
are released between sources; only bounded plot data is retained per dataset.

Distributions also offers Scatter plot with numeric X/Y selectors. Its dedicated
native job computes common axes and rasterizes the plot in Rust; React displays
the returned PNG. Sample uses a deterministic 50,000-pair reservoir per source
(seed 42). Full makes two sequential bounded passes per source and rasterizes
every finite pair, ignoring the first-N limit. Overlapping points naturally share
pixels. The All view pages six datasets at a time on common axes, preserving colors
and reporting source failures. Plot requests have separate job ownership from
relationship density; changing axes, scope or coverage discards obsolete results.

Configured XY charts normalize each source once, retain lazy series plans and
share axes across the visible series. Line charts sort by numeric X. Line/bar
aggregation groups finite Y observations by X before mark sampling; Sample keeps
at most 50,000 marks across the visible sources/series, while All rasterizes every
mark in a second bounded pass. Shared raster geometry stays in Rust. Configured
chart jobs are cancelled/superseded when their input, series, page or owner changes;
late results cannot replace the current chart. Existing single-pair image responses
remain compatible; configured images add optional per-series colors.

Both executables install the Polars OOC allocator and configure budgets before
starting threads. `CASSANDRA_MEMORY_MB`, `CASSANDRA_TEMP_MB`,
`CASSANDRA_MAX_JOBS`, `CASSANDRA_MAX_QUEUED_JOBS` default to 1024, 20480, 1, 32.
Explicit engine settings retain precedence. Cassandra workspace budgets and
Polars' process-level spill budgets are distinct operational controls, not an OS
memory sandbox. A library embedder must configure its allocator/launcher too.

Previews default to 100 rows, clamp requests to 1 through 1,000 rows, include at
most 100 columns, and truncate cell text after 256 characters with an ellipsis.
An offset at/past the end returns an empty page. Total row/column metadata describes
the full frame. Cells are display strings, not lossless typed exports. These bounds
limit IPC preview size, not dataset memory or every field of a profile summary.
Charts have further sampling/column limits in the profiling code; inspect those
before changing behavior.

### Files, permissions, and configuration

The bundled frontend has a CSP and window capabilities granting core defaults
and open/save dialogs, without a broad filesystem plugin permission. Custom Rust
commands still perform native filesystem access. Registered application commands
are available by default unless explicitly restricted through Tauri application
command permissions. Plugin permissions and dialog selection do not themselves
authorize or constrain custom-command paths. Current code has operation/extension
checks, not a comprehensive path-grant system.

When changing native access, validate operations and paths in Rust, keep permissions
narrow, and assess read/write scope and overwrite behavior for the requested
feature. Preserve local processing and CSP restrictions. Bundled frontend input
still requires validation.

Quality contracts use JSON/YAML with optional `schema` and `rules`; rules are tagged
by `type`. Rules include global `row_count` bounds and `null_ratio_max`.
Pipelines can declare optional `quality: {contract, mode}`; default `enforce`
validates the complete transformed result before publishing, while `report`
retains violations and publishes. Quality is exact, never sampled. Contract paths
resolve with source/sink paths on file import. Staged file/directory publication
backs up and restores an existing destination if its replacement rename fails;
it is not a crash-proof multi-artifact transaction.

Pipelines have named `sources`, optional `joins`, ordered
`transformations` tagged by `action`, and a Parquet `sink`. CLI and desktop use
the application loader, which accepts `.json`, `.yaml`, or `.yml`. The separate
`PipelineEngine::execute_file` helper defaults to YAML except for `.json`.
Relative source/sink paths resolve against the config
file on load. In-memory pipeline requests do not inherently retain an import-file
base path. Preserve these distinctions and existing Serde shapes in the editor.

Pipelines optionally declare `outputs`, an authoritative list of named Parquet
destinations with flat `path`, `compression`, `partition_by`, `transformations`,
optional `quality` and optional `from_step`. `from_step` counts the shared steps
to apply (0 starts after source loading/imported joins); omitted/null follows all
shared steps. Output-local operations run afterwards and do not modify other
branches. The legacy `sink`/`quality` remain the single-output fallback. The UI
synchronizes them with the first explicit output for older consumers. Omitted
pipeline compression and newly created outputs default to `uncompressed`;
explicit codecs in imported configurations are retained. Config imports resolve
every output and contract path relative to the configuration file.

Native preflight rejects duplicate/nested destinations, source replacement by an
explicit output, invalid shared prefixes and unsupported codecs. V2 materializes
branches sequentially through bounded lazy execution, retains only the first
output's preview/profile session, and stages publications before checking all
mandatory gates. A contract rejection publishes none of the outputs and retains
per-output quality reports. Publication then proceeds sequentially: an IO error
or cancellation after a completed publication can leave earlier outputs in place;
the set is not an atomic filesystem transaction. The eager legacy runner also
stages all branches before publication. Project replay freezes all output gates.
Pipeline result payloads add optional `outputs` (name, output_path, rows,
published, quality); legacy `output_path`, profile and quality remain readable.
Run reports record published paths and the sum of their rows. Frontend result
views list all outputs and let users inspect each quality report.

Projects save their catalog, execution options and analysis settings in
`project.json`. EDA report and chart preferences are optional workspace fields
so existing manifests can still be opened. The storage choice applies to future
runs. By path records source references and available profile samples. By
analysis also stores verified source snapshots and reuses identical copies.

`useProjectAutosave` serializes manual and automatic manifest writes, debounces
draft edits by 800 ms, and saves catalog/settings/history changes, navigation,
window blur, workflow starts, workspace replacement and close. Window close requests
route through the same frontend exit handler. The UI reports saving or failure
and provides a retry. Backend publication and its project-write lock preserve run
history when a manifest save races a completed project workflow.

SQL Lab keeps the last 100 query attempts in optional `workspace.query_history`
(defaulting to an empty list for older manifests). Each entry includes complete
SQL, attached aliases, a timestamp, job ID, outcome, optional duration and error.
The SQL sidebar and History shortcut provide search, paging, clear and load actions;
loading never executes a query or restores an export destination. Unfinished
attempts become interrupted when restored. Nonproject query history is retained
locally in webview storage separately from project manifests and run artifacts.

## Local Machine Learning

The Machine Learning page owns its draft across desktop navigation. Only its
Train action submits a frozen request to `start_ml_training`. The native
adapter uses the existing job queue, events and reconciliation. The shared Rust
use case reads catalog inputs with their original read options, validates
fingerprints, projects the requested columns, and checks join cardinality and
estimated output against the runtime budget before materialization.

Source inspections also drive column availability in the training setup.
Incompatible append columns remain visible but disabled, as do unsupported
predictors, task targets, evaluation columns and mismatched or repeated join
keys. Reserved target/evaluation columns cannot be selected for conflicting
roles. Controls explain unavailable choices; native training validation remains
authoritative for data values and execution constraints.

Each accepted training job uses a fresh supervised Python process. Protocol 1
uses bounded JSON lines over standard input and output for negotiation,
progress and results. A private temporary Parquet contains the training input.
The worker shares one split across all selected estimators, fits preprocessing
only on training rows and returns bounded diagnostics. Cancellation during
Python processing terminates the child. Rust publishes the report and model
artifacts together after the worker exits. Project artifacts use `runs/ml`
and the project's source storage policy. Standalone artifacts belong to the
active workspace session. The webview uses typed IPC for availability, history
and export. Export wraps a fitted `.skops` pipeline, input schema and package
versions in a ZIP.

The model catalog has 8 classification, 10 regression and 5 clustering choices:
logistic regression, Gaussian Naive Bayes, linear regression, Ridge, Lasso,
Elastic Net, decision trees, random forests, Extra Trees, gradient boosting,
nearest neighbors, SVC/SVR, K-Means, Gaussian Mixture, Mini-Batch K-Means,
Bisecting K-Means and Mean Shift. Tagged model DTOs and bounded hyperparameters
are validated in Rust; `shared/native/mlModels.ts` supplies runtime model guards
to both the IPC decoder and setup validation. Existing protocol-1 model shapes
are unchanged. `apps/ml-worker/test_models.json` is a shared test fixture for
Rust serialization/task validation, frontend configuration and Python training,
diagnostics and artifact reloads.

All clustering estimators predict on the shared holdout after fitting only on
training rows. Mean Shift derives its cluster count from bandwidth; a model
finding more than 20 centers fails with a parameter hint while remaining models
continue. Nearest-neighbor counts are checked against training rows. Numeric
scaling covers linear, neighbor, SVM and clustering models. Tree ensembles keep
bounded depths/leaf counts and one worker thread; SVM uses a bounded kernel cache.
The export README includes the standard scikit-learn internal types needed to
reload Bisecting K-Means with skops. No custom estimator classes or additional
runtime dependencies are introduced.

Each successful model card keeps metrics and adjacent Export model / Plots
actions. Plots opens a feature-local modal using only the saved diagnostic DTO;
it performs no IPC, training or dataset writes. `MlPlots.tsx` renders the
confusion matrix and per-class scores, regression scatter/residual distribution,
or clustering projection and counts. Per-class ratios and histogram bins derive
only from bounded report diagnostics. Plot coverage distinguishes sampled points
from full test-partition counts. The modal contains keyboard focus, closes with
Escape or its backdrop and restores the Plots trigger; replacing the run
unmounts its viewer. Models without diagnostics explain the disabled action.

Protocol 1 adds an optional, backward-compatible `ModelResult.plots` object.
During evaluation the worker stores up to 150 aligned test predictions/targets,
the first six numeric predictor columns (missing coordinates are null), a
classification PCA projection and up to 20 encoded feature weights when the
estimator exposes impurity importance or coefficients. The classification PCA
fits only a bounded sample of training rows. Rust and the native decoder validate
array bounds/alignment; old reports without the field remain readable. Runs with
more than four models bound the original diagnostic scatters to 400 points to
keep the combined JSON frame below the protocol limit; metrics still use every
test row. The browser only plots these saved arrays. Scatter plots are paged by
six and separated from Diagnostics and Importance tabs, with a clear message for
legacy runs that did not save the additional data.

## Neural Network Lab

Neural Network Lab is a separate desktop workflow for tabular classification
and regression with dense, sequential networks. It owns its draft, history
and model exports and uses the shared catalog and prepared database sources.
Architecture edits layers and shows bounded weight maps for saved runs.
Metrics renders bounded DTOs and labels sampled test predictions.

The shared Rust application validates the frozen request and source fingerprint,
projects selected columns to temporary Parquet, supervises one Python process,
and publishes the report and model together. Both training features use the
bounded JSON-line supervisor. Machine Learning uses its existing protocol, and
the Lab has its own versioned messages. The two Lab workers share Python
partitioning, preprocessing, batch ordering and evaluation. PyTorch and
TensorFlow/Keras implement their own training and model serialization.
Preprocessing fits only on training rows. The test partition is evaluated
after training finishes.

The Lab's Data menu can append K-means distances or one-hot memberships.
Centroids fit on the standardized training predictors and are applied to
validation and test as a fixed transform. Exports store the centroids and
feature representation. The menu also configures hidden-layer dropout,
kernel L2 and early stopping. Both workers use the shared validation-loss
rule and restore the lowest-loss epoch before the final test evaluation.
Dropout and L2 act during training. Reported losses describe predictive
error. The worker advertises optional data techniques in its ready message
and saved runs without these settings remain readable.

The `get_neural_capabilities`, `start_neural_training`, `list_neural_runs`,
`get_neural_run`, `export_neural_model` and `close_neural_session` commands are
typed in the desktop native bridge. The `neural_training` job uses the shared
queue and terminal reconciliation. A typed channel carries the effective device,
partition summary and epoch metrics. Cancellation during training kills and
waits for the worker. The report retains completed epochs already received.
Queued cancellations can end before a report exists. Workspace transitions
settle the Lab's jobs before closing the standalone session.
Training has a 90-second start limit and then stops only a worker that sends
no message for an hour, so long runs that keep reporting epochs continue.
Machine Learning keeps its one-hour total limit. Neural workers use one CPU
thread fewer than the machine has, up to 16; `CASSANDRA_NEURAL_THREADS`
overrides that count. A saved run's **Reuse settings** action copies its
request into the editable draft.

Predictors may be numeric, boolean or text. Rust projects categorical and enum
columns as strings and records which predictors are text. The shared Python
encoder standardizes numeric predictors and one-hot encodes each text predictor
over its 32 most frequent training values; missing, rare and unseen values
encode as zeros. A run's preprocessing stores the categories aligned with the
predictors, and Rust checks that they match the projected column kinds. The
encoded input is capped at 512 columns so reports stay within the protocol
frame.

**Score** applies an opened run to another catalog source with the
`start_neural_scoring` command and the `neural_scoring` job. Rust checks the
run, the source fingerprint and catalog registration, and the predictor kinds,
then copies the source to temporary Parquet with the saved model. The worker's
`--predict` mode rebuilds the network on CPU, encodes each batch with the same
encoder used in training, and writes every source column plus the prediction
(and the class probability for classification). Rust validates the returned
columns and row count and publishes the result as CSV or Parquet. Names that
collide with source columns receive a numeric suffix.

Reports and model artifacts belong to `runs/neural-network` in projects, using
the project's source storage policy, or to the active standalone workspace.
Reports are readable without Python. Exports include a PyTorch state dictionary
or Keras model, architecture, input order, label order and preprocessing.
In Windows x64, PyTorch validates CUDA with a compute test and Auto selects a
validated device or CPU. The native Windows TensorFlow worker uses CPU.
Each neural engine runs from an isolated CPython directory bundled with its
wheels. This keeps the standard Windows DLL loader for the native libraries.
Rust supervises each interpreter directly.

## Target architecture and incremental evolution

```mermaid
flowchart LR
    React["React UI and feature hooks"] --> IPC["Typed IPC bridge"]
    IPC --> Tauri["Tauri adapter and jobs"]
    CLI["CLI adapter"] --> App["Shared Rust application use cases"]
    Tauri --> App
    App --> Engines["Core, EDA, and DE engines"]
    Engines --> Files[("Local files")]
```

Use ports and adapters pragmatically: adapters translate inputs/outputs, application
use cases orchestrate reusable behavior, and core/EDA/engine modules own data
operations. Polars may remain inside Rust and be exposed to Rust callers where
appropriate; IPC carries serializable DTOs. The library remains independent of
Tauri and React. Separate terminal presentation from reusable computation as
touched code evolves. Introduce traits for concrete substitution or testing needs.

Evolve the frontend toward `app` for bootstrap/composition, `features` for workflow
components/hooks/state, and `shared` for reusable UI and native integration. App
composes features; features consume shared modules; shared must not import app or
features. App coordinates cross-feature behavior without coupling feature internals.
Centralize native commands, event decoding, and wire types behind typed functions.
Keep state near its owner and use purpose-specific hooks for native synchronization.

Apply boundaries to the requested change. Extract cohesive pieces when their
responsibilities or tests require it, without making a full migration a prerequisite
for every fix. Keep public Rust imports stable through re-exports when splitting
modules. Prefer domain names to unrelated behavior collected in generic utilities.

### Known debt and limitations

- Use cases, DTOs, sessions, and profiling share one module; CLI EDA bypasses it,
  and some EDA functions mix computation with terminal output.
- Frontend features now have separate session owners and runtime-validated IPC. Wire types remain manually mirrored; producer/consumer regression tests protect their shapes.
- Jobs still have string states and JSON results; v1 cancellation coverage remains
  uneven despite the bounded scheduler and v2 checkpoints.
- V1 profiling is eager; v2 provides disk-backed hybrid profiling. Summaries are
  not fully paginated, and preview bounds alone do not bound total memory.
- Frontend lint, Vitest and React Testing Library are configured. Generated IPC types are not configured. Cross-platform packaging requires each platform's tools and verification.

These are evolution points, not authorization to expand unrelated tasks or add
dependencies during routine work.

## Development and verification

Choose commands for the changed surface. Formatting checks do not rewrite files.
Separate pre-existing failures from regressions.

```bash
# Repository root: shared Rust library and CLI
cargo fmt --all -- --check
cargo clippy --all-targets
cargo test
cargo run -- --help
cargo run -- --run-tests

# Repository root: separate desktop Rust crate
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml

# apps/desktop: install once, then build or run
npm ci
npm run lint
npm test
npm run build
npm run tauri dev
npm run build:tauri
```

The Tauri build hook removes invalid compressed files from this app's asset
cache before packaging. `npm run build:tauri` also verifies that current CSS/JS
match the assets referenced by Cargo and present in the linked executable;
`npm run assets:check` repeats that check. This prevents an interrupted compiler
write from silently shipping an empty stylesheet. Run `npm run test:assets` for
the packaging guard's regression checks.

Root Rust needs an edition-2024 toolchain. Desktop builds also need Node/npm and
Tauri platform prerequisites. The local ML service bundles its Python runtime.
Cargo `--offline` works when dependencies are
cached. `npm run build` type-checks and builds; it does not run UI tests; run `npm test` separately.

For behavior changes, test the affected engine/use case, relevant CLI behavior,
and IPC producer/consumer together. Include meaningful invalid inputs,
strict/non-strict quality outcomes, preview bounds, session cleanup, cancellation,
or response-order cases as appropriate. Native dialogs/permissions need desktop
checks; frontend mocks do not verify them. Documentation and skill-only changes
need skill validation and reference/contract review, not full native builds.

See [README command examples](README.md#command-reference) for runnable workflows.
See [backend GUI handoff](docs/BACKEND_GUI_HANDOFF.md) for v2 wire examples,
sampling semantics, resource ownership, benchmarks and pending GUI work.

## Design references

- [Ports and Adapters, Alistair Cockburn](https://alistair.cockburn.us/hexagonal-architecture): application/adapter boundaries.
- [Tauri commands](https://v2.tauri.app/develop/calling-rust/): argument naming, serializable results/errors, and execution.
- [Tauri events and channels](https://v2.tauri.app/develop/calling-frontend/): cleanup and delivery limits for large payloads.
- [Tauri capabilities](https://v2.tauri.app/security/capabilities/): plugin/window permissions and application command exposure.


## Workbench integration and persisted projects

The desktop now consumes v2 through `shared/native`, including runtime decoders,
capabilities, preflight, terminal reconciliation and bounded preview sessions.
`app` composes independent EDA, SQL and pipeline owners; features do not import
other features. `shared/jobs` retains at most 100 terminal updates and releases
superseded result sessions. Source inspections use the same bounded native queue.
Preview reads and project/configuration IO run off the UI thread. Cancellation
remains cooperative; a request is not a terminal outcome.

The shared application adds source inspection, hybrid comparisons and versioned
local projects. Tauri translates those operations; React never computes dataset
statistics or hashes. See [the workbench guide](docs/WORKBENCH_GUIDE.md) for the
commands, project files, storage settings and statistical policy.

ExecutionOptions adds defaulted `source_options` (path-keyed, with `*` as fallback),
`source_snapshots`, `contracts` and `include_examples`. Table and pipeline sources
accept optional `read_options`. Explicit source options select strict CSV parsing
unless `parse_errors: tolerant` is supplied. Absence retains the existing loader
behavior. Source-specific options override the execution fallback. All options
are recorded in the run report. Frozen contracts and verified source snapshots
allow saved runs to repeat independently of later configuration edits.

Source fingerprints retain numeric `modified_nanos` for compatibility and add
`modified_nanos_text`. Deserialization prefers the exact string, avoiding loss of
nanosecond timestamps when a project passes through JavaScript numbers.

New native commands: `start_source_inspection`, `inspect_source`,
`start_comparison`, `create_project`, `open_project`, `save_project`,
`delete_project_run`, `start_project_workflow`, `replay_project_run`,
`read_preferences`, `write_preferences`, `read_contract`, `write_contract`.
Source inspection, comparisons, snapshots and replay use background jobs. The
original direct inspection command remains available for compatibility.

Projects store configuration and run reports in a user-selected directory.
References are the initial global default; each project can override storage.
Snapshots copy original file bytes by streaming, use content-addressed SHA-256
names, verify integrity before reuse and keep publication staging beside the
final destination. History deletion removes only known run artifacts and leaves
original sources and shared snapshots intact. Unknown project versions are
rejected without writing. Live session IDs and active jobs are never restored.

Windows sandbox verification: the isolated system TEMP used by the tool runner
can deny even a minimal Rust `fs::rename`. The same operation works under the
workspace. Set TEMP/TMP to an owned directory under `target/` for tests in that
environment; production publication keeps its normal rename/backup/restore logic.
