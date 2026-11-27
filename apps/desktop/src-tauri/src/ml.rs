use super::{backend_error, display_error, DesktopState, IpcError};
use cassandra::app::{ml, projects::StorageMode};
use cassandra::execution::storage::Workspace;
use serde::Deserialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{path::BaseDirectory, AppHandle, Manager, State};

#[derive(Default)]
pub struct MlState {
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

fn valid_session(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
}

impl MlState {
    fn store(&self, scope: Scope, create: bool) -> anyhow::Result<Option<ml::Store>> {
        match scope {
            Scope::Project { path, storage_mode } => {
                anyhow::ensure!(path.is_absolute(), "Choose an absolute project path");
                Ok(Some(ml::Store::Project {
                    root: path,
                    default_mode: storage_mode,
                }))
            }
            Scope::Session { id } => {
                anyhow::ensure!(valid_session(&id), "Invalid ML session");
                let mut sessions = self
                    .sessions
                    .lock()
                    .map_err(|_| anyhow::anyhow!("ML storage is unavailable"))?;
                let workspace = match sessions.entry(id) {
                    std::collections::hash_map::Entry::Occupied(entry) => entry.get().clone(),
                    std::collections::hash_map::Entry::Vacant(entry) if create => {
                        entry.insert(Arc::new(Workspace::new(None)?)).clone()
                    }
                    std::collections::hash_map::Entry::Vacant(_) => return Ok(None),
                };
                Ok(Some(ml::Store::Session(workspace)))
            }
        }
    }

    fn existing_store(&self, scope: Scope) -> Result<ml::Store, IpcError> {
        self.store(scope, false)
            .map_err(backend_error)?
            .ok_or_else(|| display_error("This ML session is closed"))
    }
}

fn executable(app: &AppHandle) -> PathBuf {
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("CASSANDRA_ML_WORKER") {
        return PathBuf::from(path);
    }
    let name = if cfg!(windows) {
        "cassandra-ml-worker.exe"
    } else {
        "cassandra-ml-worker"
    };
    let relative = Path::new("ml-worker").join(name);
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
pub async fn get_ml_capabilities(app: AppHandle) -> Result<ml::Capabilities, IpcError> {
    let executable = executable(&app);
    tauri::async_runtime::spawn_blocking(move || ml::capabilities(&executable))
        .await
        .map_err(display_error)
}

#[tauri::command]
pub fn start_ml_training(
    request: ml::Request,
    scope: Scope,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    request.validate().map_err(backend_error)?;
    let store = state
        .ml
        .store(scope, true)
        .map_err(backend_error)?
        .ok_or_else(|| display_error("ML storage is unavailable"))?;
    let service = state.app.clone();
    let executable = executable(&app);
    state.jobs.start_with_progress(
        &app,
        "ml_training",
        "Training models",
        move |cancel, progress| {
            let report =
                service.train_ml(request, store, &executable, cancel, |stage, index| {
                    let message = match (stage, index) {
                        ("fitting", Some(index)) => format!("Fitting model {}", index + 1),
                        ("evaluating", Some(index)) => format!("Evaluating model {}", index + 1),
                        _ => "Preparing training data".into(),
                    };
                    progress(stage, Some(message));
                })?;
            Ok(report.job_payload())
        },
    )
}

#[tauri::command]
pub async fn list_ml_runs(
    scope: Scope,
    state: State<'_, DesktopState>,
) -> Result<Vec<ml::Summary>, IpcError> {
    let Some(store) = state.ml.store(scope, false).map_err(backend_error)? else {
        return Ok(vec![]);
    };
    tauri::async_runtime::spawn_blocking(move || store.list())
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}

#[tauri::command]
pub async fn get_ml_run(
    scope: Scope,
    run_id: String,
    state: State<'_, DesktopState>,
) -> Result<ml::Report, IpcError> {
    let store = state.ml.existing_store(scope)?;
    tauri::async_runtime::spawn_blocking(move || store.read(&run_id))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}

#[tauri::command]
pub async fn export_ml_model(
    scope: Scope,
    run_id: String,
    model_index: usize,
    output: PathBuf,
    state: State<'_, DesktopState>,
) -> Result<(), IpcError> {
    let store = state.ml.existing_store(scope)?;
    tauri::async_runtime::spawn_blocking(move || store.export(&run_id, model_index, &output))
        .await
        .map_err(display_error)?
        .map_err(backend_error)
}

#[tauri::command]
pub async fn close_ml_session(id: String, state: State<'_, DesktopState>) -> Result<(), IpcError> {
    let workspace = state
        .ml
        .sessions
        .lock()
        .map_err(|_| display_error("ML storage is unavailable"))?
        .remove(&id);
    tauri::async_runtime::spawn_blocking(move || drop(workspace))
        .await
        .map_err(display_error)
}
