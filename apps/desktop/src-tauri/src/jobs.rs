use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
};
use tauri::{AppHandle, Emitter, Manager};

const EVENT_NAME: &str = "cassandra://job";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcError {
    pub code: String,
    pub message: String,
    pub recoverable: bool,
}

impl IpcError {
    pub fn new(code: impl Into<String>, message: impl Into<String>, recoverable: bool) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            recoverable,
        }
    }

    pub fn operation(error: impl std::fmt::Display) -> Self {
        Self::new("operation_failed", error.to_string(), true)
    }
}

impl From<String> for IpcError {
    fn from(message: String) -> Self {
        Self::operation(message)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobUpdate {
    pub job_id: String,
    pub kind: String,
    pub title: String,
    pub status: String,
    pub stage: String,
    pub message: Option<String>,
    pub error: Option<IpcError>,
    pub result: Option<Value>,
}

#[derive(Default)]
struct JobEntry {
    cancel: Arc<AtomicBool>,
    latest: Option<JobUpdate>,
    finished_at: Option<std::time::Instant>,
}

#[derive(Default)]
pub struct JobManager {
    jobs: Mutex<HashMap<String, JobEntry>>,
    next_id: AtomicU64,
    gate: Arc<super::gate::WorkGate>,
}

impl JobManager {
    pub fn start<F>(
        &self,
        app: &AppHandle,
        kind: &str,
        title: &str,
        run: F,
    ) -> Result<String, IpcError>
    where
        F: FnOnce(Arc<AtomicBool>) -> anyhow::Result<Value> + Send + 'static,
    {
        self.start_with_progress(app, kind, title, |cancel, _| run(cancel))
    }

    pub fn start_with_progress<F>(
        &self,
        app: &AppHandle,
        kind: &str,
        title: &str,
        run: F,
    ) -> Result<String, IpcError>
    where
        F: FnOnce(Arc<AtomicBool>, &mut dyn FnMut(&str, Option<String>)) -> anyhow::Result<Value>
            + Send
            + 'static,
    {
        let id = format!("job-{}", self.next_id.fetch_add(1, Ordering::Relaxed) + 1);
        let limits =
            cassandra::execution::RuntimeLimits::configured().map_err(IpcError::operation)?;
        self.gate
            .enqueue(&id, &limits)
            .map_err(|e| IpcError::new("queue_full", e, true))?;
        let cancel = Arc::new(AtomicBool::new(false));
        let initial = JobUpdate {
            job_id: id.clone(),
            kind: kind.to_owned(),
            title: title.to_owned(),
            status: "queued".to_owned(),
            stage: "queued".to_owned(),
            message: None,
            error: None,
            result: None,
        };
        self.jobs
            .lock()
            .map_err(|_| IpcError::operation("Job manager is unavailable"))?
            .insert(
                id.clone(),
                JobEntry {
                    cancel: cancel.clone(),
                    latest: Some(initial.clone()),
                    finished_at: None,
                },
            );
        let _ = app.emit(EVENT_NAME, initial);

        let worker_app = app.clone();
        let worker_id = id.clone();
        let worker_kind = kind.to_owned();
        let worker_title = title.to_owned();
        let worker_gate = self.gate.clone();
        thread::Builder::new()
            .name(worker_id.clone())
            .spawn(move || {
                let permit = worker_gate.acquire(&worker_id, &cancel);
                let running = JobUpdate {
                    job_id: worker_id.clone(),
                    kind: worker_kind.clone(),
                    title: worker_title.clone(),
                    status: "running".to_owned(),
                    stage: "working".to_owned(),
                    message: None,
                    error: None,
                    result: None,
                };
                if matches!(permit, Ok(Some(_))) {
                    if let Some(state) = worker_app.try_state::<super::DesktopState>() {
                        state.jobs.record(running.clone());
                    }
                    let _ = worker_app.emit(EVENT_NAME, &running);
                }
                let result = match &permit {
                    Err(e) => Err(anyhow::anyhow!(e.clone())),
                    Ok(None) => Err(anyhow::anyhow!(
                        cassandra::execution::ExecutionError::Cancelled
                    )),
                    Ok(Some(_)) => {
                        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            run(cancel.clone(), &mut |stage, message| {
                                let mut update = running.clone();
                                update.stage = stage.to_owned();
                                update.message = message;
                                if let Some(state) = worker_app.try_state::<super::DesktopState>() {
                                    state.jobs.record(update.clone());
                                }
                                let _ = worker_app.emit(EVENT_NAME, update);
                            })
                        })) {
                            Ok(result) => result,
                            Err(_) => Err(anyhow::anyhow!("Background worker panicked")),
                        }
                    }
                };
                let update = match result {
                    Ok(payload) => {
                        let contract_failed =
                            payload.get("failed").and_then(Value::as_bool) == Some(true);
                        let was_cancelled = payload.pointer("/run/status").and_then(Value::as_str)
                            == Some("cancelled");
                        let error_code = payload
                            .pointer("/run/error/code")
                            .and_then(Value::as_str)
                            .unwrap_or("contract_failed")
                            .to_owned();
                        let error_message = payload
                            .pointer("/run/error/message")
                            .and_then(Value::as_str)
                            .unwrap_or("Contract checks failed in strict mode")
                            .to_owned();
                        JobUpdate {
                            job_id: worker_id,
                            kind: worker_kind,
                            title: worker_title,
                            status: if was_cancelled {
                                "cancelled"
                            } else if contract_failed {
                                "failed"
                            } else {
                                "succeeded"
                            }
                            .to_owned(),
                            stage: if was_cancelled {
                                "cancelled"
                            } else if contract_failed {
                                "failed"
                            } else {
                                "complete"
                            }
                            .to_owned(),
                            message: contract_failed.then(|| error_message.clone()),
                            error: contract_failed
                                .then(|| IpcError::new(error_code, error_message, true)),
                            result: Some(payload),
                        }
                    }
                    Err(error) => {
                        let cancelled = error
                            .downcast_ref::<cassandra::execution::ExecutionError>()
                            .is_some_and(|e| {
                                matches!(e, cassandra::execution::ExecutionError::Cancelled)
                            });
                        JobUpdate {
                            job_id: worker_id,
                            kind: worker_kind,
                            title: worker_title,
                            status: if cancelled { "cancelled" } else { "failed" }.to_owned(),
                            stage: if cancelled { "cancelled" } else { "failed" }.to_owned(),
                            message: Some(error.to_string()),
                            error: Some(IpcError::new(
                                error
                                    .downcast_ref::<cassandra::execution::ExecutionError>()
                                    .map(|e| e.code())
                                    .unwrap_or("operation_failed"),
                                error.to_string(),
                                !cancelled,
                            )),
                            result: None,
                        }
                    }
                };
                if let Some(state) = worker_app.try_state::<super::DesktopState>() {
                    state.jobs.record(update.clone());
                }
                let _ = worker_app.emit(EVENT_NAME, &update);
            })
            .map_err(|error| {
                self.gate.remove(&id);
                let error = IpcError::new(
                    "worker_start_failed",
                    format!("Could not start background job: {error}"),
                    true,
                );
                if let Some(mut update) = self.get(&id) {
                    update.status = "failed".into();
                    update.stage = "failed".into();
                    update.error = Some(error.clone());
                    self.record(update.clone());
                    let _ = app.emit(EVENT_NAME, update);
                }
                error
            })?;
        Ok(id)
    }

    pub fn cancel(&self, id: &str) -> Result<(), IpcError> {
        let jobs = self
            .jobs
            .lock()
            .map_err(|_| IpcError::operation("Job manager is unavailable"))?;
        let entry = jobs.get(id).ok_or_else(|| {
            IpcError::new("job_not_found", format!("Job '{id}' was not found"), true)
        })?;
        if let Some(latest) = &entry.latest {
            if latest.status == "succeeded"
                || latest.status == "failed"
                || latest.status == "cancelled"
            {
                return Err(IpcError::new(
                    "job_finished",
                    format!("Job '{id}' has already finished"),
                    true,
                ));
            }
        }
        entry.cancel.store(true, Ordering::Relaxed);
        self.gate.notify();
        Ok(())
    }

    pub fn get(&self, id: &str) -> Option<JobUpdate> {
        self.jobs.lock().ok()?.get(id)?.latest.clone()
    }

    fn record(&self, update: JobUpdate) {
        if let Ok(mut jobs) = self.jobs.lock() {
            if let Some(entry) = jobs.get_mut(&update.job_id) {
                if entry.latest.as_ref().is_some_and(|v| {
                    matches!(v.status.as_str(), "succeeded" | "failed" | "cancelled")
                }) {
                    return;
                }
                entry.latest = Some(update);
                if entry.latest.as_ref().is_some_and(|v| {
                    matches!(v.status.as_str(), "succeeded" | "failed" | "cancelled")
                }) {
                    entry.finished_at = Some(std::time::Instant::now());
                }
            }
            let mut finished = jobs
                .iter()
                .filter_map(|(id, entry)| entry.finished_at.map(|when| (when, id.clone())))
                .collect::<Vec<_>>();
            finished.sort_by_key(|v| v.0);
            let excess = finished.len().saturating_sub(100);
            for (_, id) in finished.into_iter().take(excess) {
                jobs.remove(&id);
            }
        }
    }
}
