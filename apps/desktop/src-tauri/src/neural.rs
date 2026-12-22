use super::{backend_error, display_error, DesktopState, IpcError};
use cassandra::app::{
    neural,
    projects::{CatalogEntry, StorageMode},
};
use cassandra::execution::storage::Workspace;
use serde::Deserialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{ipc::Channel, path::BaseDirectory, AppHandle, Manager, State};

#[derive(Default)]
pub struct NeuralState {
    sessions: Mutex<HashMap<String, Arc<Workspace>>>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Scope {
    Project {
        path: PathBuf,
        storage_mode: StorageMode,
    },
    Session {
        id: String,
    },
}

impl NeuralState {
    fn store(&self, scope: Scope, create: bool) -> anyhow::Result<Option<neural::Store>> {
        match scope {
            Scope::Project { path, storage_mode } => {
                anyhow::ensure!(path.is_absolute(), "Choose an absolute project path");
                Ok(Some(neural::Store::Project {
                    root: path,
                    default_mode: storage_mode,
                }))
            }
            Scope::Session { id } => {
                anyhow::ensure!(
                    id.len() == 36 && id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-'),
                    "Invalid neural session"
                );
                let mut sessions = self
                    .sessions
                    .lock()
                    .map_err(|_| anyhow::anyhow!("Neural storage is unavailable"))?;
                let workspace = match sessions.entry(id) {
                    std::collections::hash_map::Entry::Occupied(entry) => entry.get().clone(),
                    std::collections::hash_map::Entry::Vacant(entry) if create => {
                        entry.insert(Arc::new(Workspace::new(None)?)).clone()
                    }
                    std::collections::hash_map::Entry::Vacant(_) => return Ok(None),
                };
                Ok(Some(neural::Store::Session(workspace)))
            }
        }
    }

    fn existing(&self, scope: Scope) -> Result<neural::Store, IpcError> {
        self.store(scope, false)
            .map_err(backend_error)?
            .ok_or_else(|| display_error("This neural session is closed"))
    }
}

fn executable(app: &AppHandle, engine: neural::Engine) -> PathBuf {
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os(match engine {
        neural::Engine::Pytorch => "CASSANDRA_PYTORCH_WORKER",
        neural::Engine::Tensorflow => "CASSANDRA_TENSORFLOW_WORKER",
    }) {
        return PathBuf::from(path);
    }
    let name = if cfg!(windows) {
        "python.exe".to_owned()
    } else {
        format!("cassandra-{}-worker", engine.name())
    };
    let relative = Path::new("neural-worker").join(engine.name()).join(name);
    if let Ok(path) = app.path().resolve(&relative, BaseDirectory::Resource) {
        if path.is_file() {
            return path;
        }
    }
    std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|dir| dir.join(&relative)))
        .unwrap_or(relative)
}

#[tauri::command]
pub async fn get_neural_capabilities(
    app: AppHandle,
    engine: neural::Engine,
) -> Result<neural::Capabilities, IpcError> {
    let path = executable(&app, engine);
    tauri::async_runtime::spawn_blocking(move || neural::capabilities(engine, &path))
        .await
        .map_err(display_error)
}

#[tauri::command]
pub fn start_neural_training(
    request: neural::Request,
    scope: Scope,
    on_progress: Channel<neural::Progress>,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    request.validate().map_err(backend_error)?;
    let path = executable(&app, request.engine);
    if !path.is_absolute() || !path.is_file() {
        return Err(display_error(
            "The selected neural worker is missing. Extract the full Cassandra desktop package.",
        ));
    }
    let store = state
        .neural
        .store(scope, true)
        .map_err(backend_error)?
        .ok_or_else(|| display_error("Neural storage is unavailable"))?;
    let service = state.app.clone();
    state.jobs.start_with_progress(
        &app,
        "neural_training",
        "Training neural network",
        move |cancel, stage| {
            stage("preparing", Some("Preparing training data".into()));
            let report = service.train_neural(request, store, &path, cancel, |event| {
                match event {
                    neural::Progress::Device { .. } => {}
                    neural::Progress::Prepared { .. } => {
                        stage("training", Some("Training neural network".into()))
                    }
                    neural::Progress::Epoch { .. } => {}
                    neural::Progress::Evaluating => {
                        stage("evaluating", Some("Evaluating test data".into()))
                    }
                }
                let _ = on_progress.send(event.clone());
            })?;
            Ok(report.job_payload())
        },
    )
}

#[tauri::command]
pub fn start_neural_scoring(
    scope: Scope,
    run_id: String,
    source: CatalogEntry,
    output: PathBuf,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let store = state.neural.existing(scope)?;
    let engine = store.read(&run_id).map_err(backend_error)?.engine();
    let path = executable(&app, engine);
    if !path.is_absolute() || !path.is_file() {
        return Err(display_error(
            "The selected neural worker is missing. Extract the full Cassandra desktop package.",
        ));
    }
    let service = state.app.clone();
    state.jobs.start_with_progress(
        &app,
        "neural_scoring",
        "Scoring with neural network",
        move |cancel, stage| {
            stage("scoring", Some("Scoring rows".into()));
            let scoring =
                service.score_neural(&store, &run_id, source, &output, &path, cancel, |rows| {
                    stage("scoring", Some(format!("Scored {rows} rows")))
                })?;
            Ok(serde_json::json!({
                "rows": scoring.rows,
                "prediction": scoring.prediction,
                "probability": scoring.probability,
                "output": output,
            }))
        },
    )
}

#[tauri::command]
pub async fn list_neural_runs(
    scope: Scope,
    state: State<'_, DesktopState>,
) -> Result<Vec<neural::Summary>, IpcError> {
    let Some(store) = state.neural.store(scope, false).map_err(backend_error)? else {
        return Ok(vec![]);
    };
    tauri::async_runtime::spawn_blocking(move || store.list())
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}

#[tauri::command]
pub async fn get_neural_run(
    scope: Scope,
    run_id: String,
    state: State<'_, DesktopState>,
) -> Result<neural::Report, IpcError> {
    let store = state.neural.existing(scope)?;
    tauri::async_runtime::spawn_blocking(move || store.read(&run_id))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}

#[tauri::command]
pub async fn export_neural_model(
    scope: Scope,
    run_id: String,
    output: PathBuf,
    state: State<'_, DesktopState>,
) -> Result<(), IpcError> {
    let store = state.neural.existing(scope)?;
    tauri::async_runtime::spawn_blocking(move || store.export(&run_id, &output))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}

#[tauri::command]
pub async fn close_neural_session(
    id: String,
    state: State<'_, DesktopState>,
) -> Result<(), IpcError> {
    let workspace = state
        .neural
        .sessions
        .lock()
        .map_err(|_| display_error("Neural storage is unavailable"))?
        .remove(&id);
    tauri::async_runtime::spawn_blocking(move || drop(workspace))
        .await
        .map_err(display_error)
}
