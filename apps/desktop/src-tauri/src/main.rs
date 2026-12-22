#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod file_menu;
mod gate;
mod ml;
mod neural;
mod project_import;

#[global_allocator]
static ALLOCATOR: cassandra::execution::StreamingAllocator =
    cassandra::execution::StreamingAllocator;
mod jobs;

use cassandra::app::{CassandraApp, ConvertRequest, EdaRequest, QueryRequest};
use jobs::{IpcError, JobManager, JobUpdate};
use serde::Serialize;
use serde_json::Value;
use std::{fs, path::PathBuf, sync::atomic::Ordering};
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
struct DesktopState {
    app: CassandraApp,
    jobs: JobManager,
    ml: ml::MlState,
    neural: neural::NeuralState,
    credentials: project_import::Credentials,
}

#[tauri::command]
fn start_open_dataset(
    path: PathBuf,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state
        .jobs
        .start(&app, "open_dataset", "Opening dataset", move |cancel| {
            check_cancel(&cancel)?;
            let summary = service.open_dataset(&path, Some(100))?;
            if let Err(error) = check_cancel(&cancel) {
                let _ = service.close_dataset(&summary.dataset_id);
                return Err(error);
            }
            to_value(summary)
        })
}

#[tauri::command]
async fn get_preview(
    dataset_id: String,
    offset: usize,
    limit: usize,
    state: State<'_, DesktopState>,
) -> Result<cassandra::app::DataPreview, IpcError> {
    let service = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || service.preview(&dataset_id, offset, limit))
        .await
        .map_err(display_error)?
        .map_err(display_error)
}

#[tauri::command]
fn close_dataset(dataset_id: String, state: State<'_, DesktopState>) -> Result<(), IpcError> {
    state.app.close_dataset(&dataset_id).map_err(display_error)
}

#[tauri::command]
async fn get_selection_preview(
    dataset_id: String,
    offset: usize,
    limit: usize,
    columns: Vec<String>,
    state: State<'_, DesktopState>,
) -> Result<cassandra::app::DataPreview, IpcError> {
    let service = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.selection_preview(&dataset_id, offset, limit, &columns)
    })
    .await
    .map_err(display_error)?
    .map_err(display_error)
}

#[tauri::command]
fn start_export_selection(
    selection: cassandra::app::selection::DatasetSelection,
    output: PathBuf,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    let prepared = service
        .prepare_selection_export(selection, output)
        .map_err(display_error)?;
    state
        .jobs
        .start(&app, "selection", "Saving selected data", move |cancel| {
            to_value(service.export_prepared_selection(prepared, cancel)?)
        })
}

#[tauri::command]
async fn discover_quality_contracts(root: PathBuf) -> Result<Vec<PathBuf>, IpcError> {
    tauri::async_runtime::spawn_blocking(move || {
        cassandra::app::contracts::discover_quality_contracts(&root)
    })
    .await
    .map_err(display_error)?
    .map_err(backend_error)
}

#[tauri::command]
fn start_selection_dataset(
    selection: cassandra::app::selection::DatasetSelection,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    let prepared = service
        .prepare_selection(selection)
        .map_err(backend_error)?;
    state.jobs.start(
        &app,
        "selection_dataset",
        "Preparing selected data for plots",
        move |cancel| to_value(service.open_prepared_selection(prepared, cancel)?),
    )
}

#[tauri::command]
fn start_relationship_plot(
    request: cassandra::app::relationships::RelationshipRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state.jobs.start(
        &app,
        "plot_relationship",
        "Rendering all relationship data",
        move |cancel| to_value(service.plot_relationship(request, cancel)?),
    )
}

#[tauri::command]
fn start_chart_plot(
    request: cassandra::app::chart::ChartRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    request.options.validate().map_err(backend_error)?;
    let service = state.app.clone();
    state.jobs.start(
        &app,
        "plot_chart",
        "Rendering configured chart",
        move |cancel| to_value(service.plot_chart(request, cancel)?),
    )
}

#[tauri::command]
fn start_eda(
    request: EdaRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state
        .jobs
        .start(&app, "eda", "Profiling dataset", move |cancel| {
            check_cancel(&cancel)?;
            let result =
                service.run_eda_with_cancel(&request, || cancel.load(Ordering::Relaxed))?;
            to_value(result)
        })
}

#[tauri::command]
fn start_query(
    request: QueryRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state
        .jobs
        .start(&app, "query", "Executing SQL query", move |cancel| {
            check_cancel(&cancel)?;
            to_value(service.execute_query(&request)?)
        })
}

#[tauri::command]
fn start_validation(
    dataset_path: PathBuf,
    rules_path: PathBuf,
    strict: bool,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state.jobs.start(
        &app,
        "validation",
        "Checking data contract",
        move |cancel| {
            check_cancel(&cancel)?;
            to_value(service.validate(&dataset_path, &rules_path, strict)?)
        },
    )
}

#[tauri::command]
fn start_pipeline(
    config: cassandra::engine::pipeline::PipelineConfig,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state
        .jobs
        .start(&app, "pipeline", "Running pipeline", move |cancel| {
            check_cancel(&cancel)?;
            to_value(
                service
                    .run_pipeline_config_with_cancel(config, || cancel.load(Ordering::Relaxed))?,
            )
        })
}

#[tauri::command]
fn start_conversion(
    request: ConvertRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state.jobs.start(&app, "conversion", "Converting data", move |cancel| {
        check_cancel(&cancel)?;
        let files_converted = service.convert_with_cancel(&request, || cancel.load(Ordering::Relaxed))?;
        to_value(serde_json::json!({ "filesConverted": files_converted, "outputPath": request.output.display().to_string() }))
    })
}

#[tauri::command]
async fn read_pipeline(
    path: PathBuf,
    state: State<'_, DesktopState>,
) -> Result<cassandra::engine::pipeline::PipelineConfig, IpcError> {
    let service = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || service.load_pipeline(&path))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}

#[tauri::command]
async fn write_pipeline(
    path: PathBuf,
    config: cassandra::engine::pipeline::PipelineConfig,
) -> Result<(), IpcError> {
    tauri::async_runtime::spawn_blocking(move || write_pipeline_file(path, config))
        .await
        .map_err(display_error)?
}

fn write_pipeline_file(
    path: PathBuf,
    config: cassandra::engine::pipeline::PipelineConfig,
) -> Result<(), IpcError> {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default();
    let content = if ext.eq_ignore_ascii_case("json") {
        serde_json::to_string_pretty(&config).map_err(display_error)?
    } else if ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml") {
        serde_yaml::to_string(&config).map_err(display_error)?
    } else {
        return Err(IpcError::new(
            "unsupported_format",
            "Pipeline extension must be .yaml, .yml, or .json",
            true,
        ));
    };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(display_error)?;
    }
    let publication =
        cassandra::execution::storage::Publication::new(&path).map_err(display_error)?;
    fs::write(&publication.staging, content).map_err(display_error)?;
    publication
        .publish(
            &cassandra::execution::ExecutionContext::new(Default::default(), Default::default())
                .map_err(display_error)?,
        )
        .map_err(display_error)
}

#[tauri::command]
fn cancel_job(job_id: String, state: State<'_, DesktopState>) -> Result<(), IpcError> {
    state.jobs.cancel(&job_id)
}

#[tauri::command]
fn get_job(job_id: String, state: State<'_, DesktopState>) -> Option<JobUpdate> {
    state.jobs.get(&job_id)
}

#[tauri::command]
fn get_backend_capabilities(
    state: State<'_, DesktopState>,
) -> Result<cassandra::app::v2::BackendCapabilities, IpcError> {
    state.app.backend_capabilities().map_err(display_error)
}

#[tauri::command]
async fn inspect_workflow_v2(
    request: cassandra::app::v2::WorkflowRequestV2,
    state: State<'_, DesktopState>,
) -> Result<cassandra::execution::ExecutionPlan, IpcError> {
    let service = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || service.inspect_workflow(&request))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}

#[tauri::command]
fn start_workflow_v2(
    request: cassandra::app::v2::WorkflowRequestV2,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    // Validate cheap options here; metadata and file work run on the worker.
    request.options.validate().map_err(backend_error)?;
    let service = state.app.clone();
    state.jobs.start(
        &app,
        "workflow_v2",
        "Executing backend workflow",
        move |cancel| to_value(service.run_workflow_v2(request, cancel)?),
    )
}

#[tauri::command]
fn get_run_report(
    run_id: String,
    state: State<'_, DesktopState>,
) -> Result<cassandra::app::v2::RunReport, IpcError> {
    state.app.get_run_report(&run_id).map_err(display_error)
}

#[tauri::command]
fn start_source_inspection(
    path: PathBuf,
    read_options: cassandra::core::source_options::SourceReadOptions,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    read_options.validate().map_err(backend_error)?;
    let service = state.app.clone();
    state.jobs.start(
        &app,
        "source_inspection",
        "Inspecting source",
        move |cancel| to_value(service.inspect_source_with_cancel(&path, read_options, cancel)?),
    )
}
#[tauri::command]
async fn inspect_source(
    path: PathBuf,
    read_options: cassandra::core::source_options::SourceReadOptions,
    state: State<'_, DesktopState>,
) -> Result<cassandra::app::sources::SourceMetadata, IpcError> {
    let service = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || service.inspect_source(&path, read_options))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}
#[tauri::command]
async fn read_sql_file(path: PathBuf) -> Result<String, IpcError> {
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<String> {
        if !path.is_absolute()
            || !path
                .extension()
                .is_some_and(|extension| extension.to_string_lossy().eq_ignore_ascii_case("sql"))
        {
            anyhow::bail!("Select an absolute .sql file");
        }
        let metadata = fs::metadata(&path)?;
        if !metadata.is_file() {
            anyhow::bail!("The selected SQL path is not a file");
        }
        if metadata.len() > 10 * 1024 * 1024 {
            anyhow::bail!("SQL query files must be 10 MiB or smaller");
        }
        Ok(fs::read_to_string(path)?)
    })
    .await
    .map_err(display_error)?
    .map_err(backend_error)
}
#[tauri::command]
fn start_comparison(
    request: cassandra::app::comparison::ComparisonRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state
        .jobs
        .start(&app, "comparison", "Comparing datasets", move |cancel| {
            to_value(service.compare_datasets(request, cancel)?)
        })
}
#[tauri::command]
fn start_scatter_plot(
    request: cassandra::app::scatter::PlotScatterRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    request.options.validate().map_err(backend_error)?;
    let service = state.app.clone();
    state.jobs.start(
        &app,
        "plot_scatter",
        "Rendering scatter plot",
        move |cancel| to_value(service.plot_scatter(request, cancel)?),
    )
}

#[tauri::command]
fn start_plot_density(
    request: cassandra::app::comparison::PlotDensityRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    request.options.validate().map_err(backend_error)?;
    let service = state.app.clone();
    state.jobs.start(
        &app,
        "plot_density",
        "Plotting full-data density",
        move |cancel| to_value(service.full_plot_density(request, cancel)?),
    )
}

#[tauri::command]
fn start_catalog_exploration(
    request: cassandra::app::comparison::CatalogExplorationRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    request.options.validate().map_err(backend_error)?;
    let service = state.app.clone();
    let title = match request.coverage {
        cassandra::app::comparison::PlotCoverage::Full => "Preparing full-data plots",
        cassandra::app::comparison::PlotCoverage::Sample => "Comparing dataset samples",
    };
    state
        .jobs
        .start(&app, "catalog_exploration", title, move |cancel| {
            to_value(service.explore_catalog(request, cancel)?)
        })
}

#[tauri::command]
async fn discover_project_sources(
    path: PathBuf,
    inputs: Vec<PathBuf>,
) -> Result<Vec<cassandra::execution::SourceFingerprint>, IpcError> {
    tauri::async_runtime::spawn_blocking(move || {
        cassandra::app::projects::discover_project_sources(&path, &inputs)
    })
    .await
    .map_err(display_error)?
    .map_err(backend_error)
}
#[tauri::command]
async fn create_project(
    path: PathBuf,
    name: String,
    state: State<'_, DesktopState>,
) -> Result<cassandra::app::projects::OpenProject, IpcError> {
    let service = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || service.create_project(&path, name))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}
#[tauri::command]
async fn open_project(
    path: PathBuf,
    state: State<'_, DesktopState>,
) -> Result<cassandra::app::projects::OpenProject, IpcError> {
    let service = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || service.open_project(&path))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}
#[tauri::command]
async fn save_project(
    path: PathBuf,
    project: cassandra::app::projects::ProjectManifest,
    state: State<'_, DesktopState>,
) -> Result<(), IpcError> {
    let service = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || service.save_project(&path, &project))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}
#[tauri::command]
async fn delete_project_run(
    path: PathBuf,
    run_id: String,
    state: State<'_, DesktopState>,
) -> Result<(), IpcError> {
    let service = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || service.delete_project_run(&path, &run_id))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}
#[tauri::command]
fn start_project_workflow(
    path: PathBuf,
    request: cassandra::app::v2::WorkflowRequestV2,
    storage_mode: cassandra::app::projects::StorageMode,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    request.options.validate().map_err(backend_error)?;
    let service = state.app.clone();
    state.jobs.start(
        &app,
        "workflow_v2",
        "Executing project workflow",
        move |cancel| {
            to_value(service.run_project_workflow(&path, request, storage_mode, cancel)?)
        },
    )
}
#[tauri::command]
fn replay_project_run(
    path: PathBuf,
    run_id: String,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state.jobs.start(
        &app,
        "workflow_v2",
        "Repeating saved workflow",
        move |cancel| to_value(service.replay_project_run(&path, &run_id, cancel)?),
    )
}
#[tauri::command]
async fn read_preferences(
    app: AppHandle,
) -> Result<cassandra::app::projects::Preferences, IpcError> {
    use tauri::Manager;
    let path = app
        .path()
        .app_config_dir()
        .map_err(display_error)?
        .join("preferences.json");
    tauri::async_runtime::spawn_blocking(move || cassandra::app::projects::load_preferences(&path))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}
#[tauri::command]
async fn write_preferences(
    preferences: cassandra::app::projects::Preferences,
    app: AppHandle,
) -> Result<(), IpcError> {
    use tauri::Manager;
    let path = app
        .path()
        .app_config_dir()
        .map_err(display_error)?
        .join("preferences.json");
    tauri::async_runtime::spawn_blocking(move || {
        cassandra::app::projects::save_preferences(&path, &preferences)
    })
    .await
    .map_err(display_error)?
    .map_err(backend_error)
}
#[tauri::command]
async fn read_contract(path: PathBuf) -> Result<cassandra::engine::quality::Contract, IpcError> {
    tauri::async_runtime::spawn_blocking(move || {
        cassandra::engine::quality::Contract::from_file(&path)
    })
    .await
    .map_err(display_error)?
    .map_err(backend_error)
}
#[tauri::command]
async fn write_contract(
    path: PathBuf,
    contract: cassandra::engine::quality::Contract,
) -> Result<(), IpcError> {
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<()> {
        let content = if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("json"))
        {
            serde_json::to_string_pretty(&contract)?
        } else if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("yaml") || e.eq_ignore_ascii_case("yml"))
        {
            serde_yaml::to_string(&contract)?
        } else {
            anyhow::bail!("Contract extension must be JSON or YAML");
        };
        let publication = cassandra::execution::storage::Publication::new(&path)?;
        fs::write(&publication.staging, content)?;
        publication.publish(&cassandra::execution::ExecutionContext::new(
            Default::default(),
            Default::default(),
        )?)
    })
    .await
    .map_err(display_error)?
    .map_err(backend_error)
}

fn check_cancel(cancel: &std::sync::Arc<std::sync::atomic::AtomicBool>) -> anyhow::Result<()> {
    if cancel.load(Ordering::Relaxed) {
        anyhow::bail!(cassandra::execution::ExecutionError::Cancelled);
    }
    Ok(())
}

fn to_value<T: Serialize>(value: T) -> anyhow::Result<Value> {
    Ok(serde_json::to_value(value)?)
}
fn display_error(error: impl std::fmt::Display) -> IpcError {
    IpcError::operation(error)
}
fn backend_error(error: anyhow::Error) -> IpcError {
    let code = error
        .downcast_ref::<cassandra::execution::ExecutionError>()
        .map(|e| e.code())
        .unwrap_or("operation_failed");
    IpcError::new(code, format!("{error:#}"), code != "cancelled")
}

fn main() {
    // SAFETY: no Tauri runtime or workers exist before the builder starts.
    if let Err(error) = unsafe { cassandra::execution::initialize_runtime_before_threads() } {
        eprintln!("Invalid backend runtime configuration: {error:#}");
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(DesktopState::default())
        .setup(|app| {
            file_menu::install(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit("cassandra://file-menu", "exit");
            }
        })
        .invoke_handler(tauri::generate_handler![
            file_menu::configure_file_menu,
            file_menu::confirm_project_close,
            file_menu::exit_application,
            start_open_dataset,
            get_preview,
            get_selection_preview,
            start_export_selection,
            discover_quality_contracts,
            start_selection_dataset,
            start_relationship_plot,
            start_chart_plot,
            close_dataset,
            start_eda,
            start_query,
            start_validation,
            start_pipeline,
            start_conversion,
            read_pipeline,
            write_pipeline,
            cancel_job,
            get_job,
            get_backend_capabilities,
            inspect_workflow_v2,
            start_workflow_v2,
            get_run_report,
            start_source_inspection,
            replay_project_run,
            create_project,
            discover_project_sources,
            project_import::start_database_discovery,
            project_import::start_database_import,
            project_import::start_database_attach,
            project_import::start_database_refresh,
            project_import::forget_database_password,
            project_import::clear_database_session,
            project_import::start_sql_schema,
            inspect_source,
            read_sql_file,
            start_comparison,
            ml::get_ml_capabilities,
            ml::start_ml_training,
            ml::list_ml_runs,
            ml::get_ml_run,
            ml::export_ml_model,
            ml::close_ml_session,
            neural::get_neural_capabilities,
            neural::start_neural_training,
            neural::start_neural_scoring,
            neural::list_neural_runs,
            neural::get_neural_run,
            neural::export_neural_model,
            neural::close_neural_session,
            start_catalog_exploration,
            start_plot_density,
            start_scatter_plot,
            open_project,
            save_project,
            delete_project_run,
            start_project_workflow,
            read_preferences,
            write_preferences,
            read_contract,
            write_contract
        ])
        .run(tauri::generate_context!())
        .expect("error while running Cassandra desktop");
}
