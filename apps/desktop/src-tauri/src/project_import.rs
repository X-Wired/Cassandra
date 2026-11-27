use super::{to_value, DesktopState, IpcError};
use cassandra::app::database::{self, DatabaseConnection, DatabaseTable};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, State};

#[derive(Default, Clone)]
pub struct Credentials(Arc<Mutex<HashMap<String, String>>>);

impl Credentials {
    fn read(&self, key: &str) -> Option<String> {
        let cached = self.0.lock().ok()?.get(key).cloned();
        cached.or_else(|| keyring_entry(key).ok()?.get_password().ok())
    }

    fn put(&self, key: &str, password: &str) -> anyhow::Result<()> {
        self.0
            .lock()
            .map_err(|_| anyhow::anyhow!("Credential session unavailable"))?
            .insert(key.to_owned(), password.to_owned());
        Ok(())
    }

    fn clear(&self) -> anyhow::Result<()> {
        self.0
            .lock()
            .map_err(|_| anyhow::anyhow!("Credential session unavailable"))?
            .clear();
        Ok(())
    }
}

fn credential_key(root: &Path, connection: &DatabaseConnection) -> anyhow::Result<Option<String>> {
    if let DatabaseConnection::Postgres {
        host, port, user, ..
    } = connection
    {
        let data = serde_json::to_vec(&(std::fs::canonicalize(root)?, host, port, user))?;
        return Ok(Some(
            Sha256::digest(data)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect(),
        ));
    }
    Ok(None)
}

fn keyring_entry(key: &str) -> keyring::v1::Result<keyring::v1::Entry> {
    keyring::v1::Entry::new("dev.cassandra.desktop.postgres", key)
}

fn remember_password(key: &str, password: &str, warnings: &mut Vec<String>) {
    if keyring_entry(key)
        .and_then(|entry| entry.set_password(password))
        .is_err()
    {
        warnings.push("The system credential store could not save the password. It is available for this session.".into());
    }
}

#[derive(Deserialize)]
pub struct DiscoveryRequest {
    connection: DatabaseConnection,
    databases: Vec<String>,
    password: Option<String>,
}

#[tauri::command]
pub fn start_database_discovery(
    path: PathBuf,
    request: DiscoveryRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    let credentials = state.credentials.clone();
    state.jobs.start(
        &app,
        "database_discovery",
        "Discovering databases and tables",
        move |cancel| {
            service.open_project(&path)?;
            let connection = request.connection.normalized()?;
            let key = credential_key(&path, &connection)?;
            let password = request
                .password
                .clone()
                .or_else(|| key.as_deref().and_then(|key| credentials.read(key)));
            let result =
                database::discover(&connection, &request.databases, password.as_deref(), cancel)?;
            if let (Some(key), Some(password)) = (key, request.password) {
                credentials.put(&key, &password)?;
            }
            to_value(result)
        },
    )
}

#[derive(Deserialize)]
pub struct ImportRequest {
    connection: DatabaseConnection,
    tables: Vec<DatabaseTable>,
    connected: bool,
    remember: bool,
}

#[tauri::command]
pub fn start_database_import(
    path: PathBuf,
    request: ImportRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    let credentials = state.credentials.clone();
    state.jobs.start(
        &app,
        "database_import",
        "Importing database tables",
        move |cancel| {
            let connection = request.connection.normalized()?;
            let key = credential_key(&path, &connection)?;
            let password = key.as_deref().and_then(|key| credentials.read(key));
            let mut result = service.import_database(
                &path,
                connection,
                request.tables,
                request.connected,
                password.as_deref(),
                cancel,
            )?;
            if request.connected && request.remember && !result.entries.is_empty() {
                if let (Some(key), Some(password)) = (key.as_deref(), password.as_deref()) {
                    remember_password(key, password, &mut result.warnings);
                }
            }
            to_value(result)
        },
    )
}

#[derive(Deserialize)]
pub struct QuickAttachRequest {
    connection: DatabaseConnection,
    tables: Vec<DatabaseTable>,
    remember: bool,
}

#[tauri::command]
pub fn start_database_attach(
    path: PathBuf,
    request: QuickAttachRequest,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    let credentials = state.credentials.clone();
    state
        .jobs
        .start(&app, "database_attach", "Adding SQL sources", move |_| {
            let connection = request.connection.normalized()?;
            let key = credential_key(&path, &connection)?;
            let mut result =
                service.add_quick_database_sources(&path, connection, request.tables)?;
            if request.remember && !result.entries.is_empty() {
                if let (Some(key), Some(password)) = (
                    key.as_deref(),
                    key.as_deref().and_then(|key| credentials.read(key)),
                ) {
                    remember_password(key, &password, &mut result.warnings);
                }
            }
            to_value(result)
        })
}

#[tauri::command]
pub fn start_database_refresh(
    path: PathBuf,
    id: String,
    password: Option<String>,
    remember: bool,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    let credentials = state.credentials.clone();
    state.jobs.start(
        &app,
        "database_refresh",
        "Refreshing database table",
        move |cancel| {
            let origin = service
                .open_project(&path)?
                .project
                .catalog
                .into_iter()
                .find(|entry| entry.id == id)
                .and_then(|entry| entry.database)
                .filter(|origin| origin.connected)
                .ok_or_else(|| {
                    anyhow::anyhow!("Connected database source is no longer registered")
                })?;
            let key = credential_key(&path, &origin.connection)?;
            let password =
                password.or_else(|| key.as_deref().and_then(|key| credentials.read(key)));
            let mut result = service.refresh_database(&path, &id, password.as_deref(), cancel)?;
            if let (Some(key), Some(password)) = (key.as_deref(), password.as_deref()) {
                if credentials.put(key, password).is_err() {
                    result
                        .warnings
                        .push("Could not retain the password for this session.".into());
                }
                if remember {
                    remember_password(key, password, &mut result.warnings);
                }
            }
            to_value(result)
        },
    )
}

#[tauri::command]
pub async fn forget_database_password(
    path: PathBuf,
    id: String,
    state: State<'_, DesktopState>,
) -> Result<(), IpcError> {
    let service = state.app.clone();
    let credentials = state.credentials.clone();
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<()> {
        let origin = service
            .open_project(&path)?
            .project
            .catalog
            .into_iter()
            .find(|entry| entry.id == id)
            .and_then(|entry| entry.database)
            .ok_or_else(|| anyhow::anyhow!("Database source is no longer registered"))?;
        if let Some(key) = credential_key(&path, &origin.connection)? {
            credentials
                .0
                .lock()
                .map_err(|_| anyhow::anyhow!("Credential session unavailable"))?
                .remove(&key);
            match keyring_entry(&key).and_then(|entry| entry.delete_credential()) {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(_) => {
                    anyhow::bail!("Could not remove the password from the system credential store")
                }
            }
        }
        Ok(())
    })
    .await
    .map_err(IpcError::operation)?
    .map_err(IpcError::operation)
}

#[tauri::command]
pub fn clear_database_session(state: State<'_, DesktopState>) -> Result<(), IpcError> {
    state.credentials.clear().map_err(IpcError::operation)
}

#[tauri::command]
pub fn start_sql_schema(
    path: PathBuf,
    id: String,
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let service = state.app.clone();
    state
        .jobs
        .start(&app, "sql_schema", "Reading SQL schema", move |cancel| {
            to_value(service.inspect_sql_schema(&path, &id, cancel)?)
        })
}
