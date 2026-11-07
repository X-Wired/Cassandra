//! Resource-aware execution shared by the CLI and native adapters.
mod csv_schema;
pub mod external;
#[cfg(test)]
mod pipeline_outputs_tests;
pub mod preflight;
pub mod profile;
pub mod source;
pub mod storage;
#[cfg(test)]
mod tests;

use anyhow::{Context, Result, anyhow, bail};
use polars::prelude::*;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    num::NonZeroUsize,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

pub const LARGE_FILE_BYTES: u64 = 1_000_000_000;
pub const DEFAULT_BATCH_ROWS: usize = 65_536;
pub use polars_ooc::Allocator as StreamingAllocator;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// Set engine defaults once, before starting worker or UI threads. Explicit
/// POLARS settings supplied by the launcher retain precedence.
///
/// # Safety
/// The caller must call this before any other threads can read the process
/// environment. Embedders already running threads must configure their launcher.
pub unsafe fn initialize_runtime_before_threads() -> Result<()> {
    let limits = RuntimeLimits::configured()?;
    for (name, value) in [
        (
            "POLARS_OOC_MEMORY_BUDGET_MB",
            (limits.memory_bytes / 1_000_000).max(1).to_string(),
        ),
        (
            "POLARS_OOC_DISK_BUDGET_MB",
            (limits.temp_bytes / 1_000_000).max(1).to_string(),
        ),
    ] {
        if std::env::var_os(name).is_none() {
            // SAFETY: inherited from this function's documented startup contract.
            unsafe {
                std::env::set_var(name, value);
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionMode {
    #[default]
    Auto,
    InMemory,
    Chunked,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ExecutionOptions {
    pub mode: ExecutionMode,
    pub batch_rows: usize,
    pub temp_dir: Option<PathBuf>,
    /// Deliberate first-N limit, independent of batch size.
    pub row_limit: Option<usize>,
    #[serde(default)]
    pub source_options:
        std::collections::BTreeMap<PathBuf, crate::core::source_options::SourceReadOptions>,
    #[serde(default)]
    pub source_snapshots: std::collections::BTreeMap<PathBuf, PathBuf>,
    #[serde(default)]
    pub include_examples: bool,
    #[serde(default)]
    pub contracts: std::collections::BTreeMap<PathBuf, crate::engine::quality::Contract>,
}
impl Default for ExecutionOptions {
    fn default() -> Self {
        Self {
            mode: ExecutionMode::Auto,
            batch_rows: DEFAULT_BATCH_ROWS,
            temp_dir: None,
            row_limit: None,
            source_options: Default::default(),
            source_snapshots: Default::default(),
            include_examples: false,
            contracts: Default::default(),
        }
    }
}
impl ExecutionOptions {
    pub fn validate(&self) -> Result<()> {
        for options in self.source_options.values() {
            options.validate()?;
        }
        if self.batch_rows == 0 || self.batch_rows > IdxSize::MAX as usize {
            bail!(ExecutionError::InvalidOptions(
                "batch_rows must be positive and fit a Polars row index".into()
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeLimits {
    pub memory_bytes: u64,
    pub temp_bytes: u64,
    pub max_jobs: usize,
    pub max_queued_jobs: usize,
}
impl RuntimeLimits {
    pub fn from_environment() -> Result<Self> {
        fn value(name: &str, default: u64) -> Result<u64> {
            let n = match std::env::var(name) {
                Ok(s) => s
                    .parse::<u64>()
                    .with_context(|| format!("Invalid {name}"))?,
                Err(std::env::VarError::NotPresent) => default,
                Err(e) => return Err(e.into()),
            };
            if n == 0 {
                bail!("{name} must be positive");
            }
            Ok(n)
        }
        Ok(Self {
            memory_bytes: value("CASSANDRA_MEMORY_MB", 1024)?
                .checked_mul(1024 * 1024)
                .context("Memory budget overflow")?,
            temp_bytes: value("CASSANDRA_TEMP_MB", 20 * 1024)?
                .checked_mul(1024 * 1024)
                .context("Temporary budget overflow")?,
            max_jobs: value("CASSANDRA_MAX_JOBS", 1)? as usize,
            max_queued_jobs: value("CASSANDRA_MAX_QUEUED_JOBS", 32)? as usize,
        })
    }
    pub fn configured() -> Result<Self> {
        static LIMITS: OnceLock<std::result::Result<RuntimeLimits, String>> = OnceLock::new();
        LIMITS
            .get_or_init(|| Self::from_environment().map_err(|e| e.to_string()))
            .clone()
            .map_err(anyhow::Error::msg)
    }
}

#[derive(Debug)]
pub enum ExecutionError {
    Cancelled,
    ResourceLimit(String),
    SourceChanged(PathBuf),
    Unsupported(String),
    InvalidOptions(String),
}
impl std::fmt::Display for ExecutionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Cancelled => write!(f, "Execution cancelled at a safe boundary"),
            Self::ResourceLimit(s) => write!(f, "Resource limit: {s}"),
            Self::SourceChanged(p) => write!(f, "Source changed during execution: {}", p.display()),
            Self::Unsupported(s) => write!(f, "Unsupported execution: {s}"),
            Self::InvalidOptions(s) => write!(f, "Invalid execution options: {s}"),
        }
    }
}
impl std::error::Error for ExecutionError {}
impl ExecutionError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::ResourceLimit(_) => "resource_limit",
            Self::SourceChanged(_) => "source_changed",
            Self::Unsupported(_) => "unsupported_execution",
            Self::InvalidOptions(_) => "invalid_options",
        }
    }
}

pub fn unique_id() -> String {
    format!(
        "{}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        NEXT_ID.fetch_add(1, Ordering::Relaxed)
    )
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SourceFingerprint {
    pub path: PathBuf,
    pub bytes: u64,
    pub modified_nanos: Option<u128>,
    pub modified_nanos_text: Option<String>,
}
impl<'de> Deserialize<'de> for SourceFingerprint {
    fn deserialize<D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Wire {
            path: PathBuf,
            bytes: u64,
            modified_nanos: Option<u128>,
            #[serde(default)]
            modified_nanos_text: Option<String>,
        }
        let wire = Wire::deserialize(deserializer)?;
        let modified_nanos = if let Some(text) = wire.modified_nanos_text {
            Some(text.parse().map_err(serde::de::Error::custom)?)
        } else {
            wire.modified_nanos
        };
        Ok(Self {
            path: wire.path,
            bytes: wire.bytes,
            modified_nanos,
            modified_nanos_text: modified_nanos.map(|v| v.to_string()),
        })
    }
}

impl SourceFingerprint {
    pub fn read(path: &Path) -> Result<Self> {
        let m = fs::metadata(path).with_context(|| format!("Reading source {}", path.display()))?;
        if !m.is_file() {
            bail!("Source is not a file: {}", path.display());
        }
        let modified_nanos = m
            .modified()
            .ok()
            .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
            .map(|v| v.as_nanos());
        Ok(Self {
            path: path.to_path_buf(),
            bytes: m.len(),
            modified_nanos,
            modified_nanos_text: modified_nanos.map(|v| v.to_string()),
        })
    }

    pub fn verify(&self) -> Result<()> {
        if &Self::read(&self.path)? != self {
            bail!(ExecutionError::SourceChanged(self.path.clone()));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionPlan {
    pub sources: Vec<SourceFingerprint>,
    pub input_bytes: u64,
    pub estimated_expanded_bytes: u64,
    pub resolved_mode: ExecutionMode,
    pub batch_rows: usize,
    pub global_operations: Vec<String>,
    pub additional_passes: usize,
    pub uses_temporary_files: bool,
    pub warnings: Vec<String>,
}
pub fn inspect(paths: &[PathBuf], options: &ExecutionOptions) -> Result<ExecutionPlan> {
    options.validate()?;
    let sources = paths
        .iter()
        .map(|p| SourceFingerprint::read(p))
        .collect::<Result<Vec<_>>>()?;
    let input_bytes = sources.iter().try_fold(0u64, |a, s| {
        a.checked_add(s.bytes).context("Input size overflow")
    })?;
    let mut expanded = 0u64;
    for s in &sources {
        expanded = expanded.saturating_add(source::expanded_bytes(&s.path)?.max(s.bytes));
    }
    let resolved_mode = match options.mode {
        ExecutionMode::Auto if input_bytes > LARGE_FILE_BYTES || expanded > LARGE_FILE_BYTES => {
            ExecutionMode::Chunked
        }
        ExecutionMode::Auto => ExecutionMode::InMemory,
        mode => mode,
    };
    Ok(ExecutionPlan {
        sources,
        input_bytes,
        estimated_expanded_bytes: expanded,
        resolved_mode,
        batch_rows: options.batch_rows,
        global_operations: vec![],
        additional_passes: 0,
        uses_temporary_files: resolved_mode == ExecutionMode::Chunked,
        warnings: vec![],
    })
}

#[derive(Clone)]
pub struct ExecutionContext {
    pub options: ExecutionOptions,
    pub limits: RuntimeLimits,
    pub workspace: Arc<storage::Workspace>,
    pub cancel: Arc<AtomicBool>,
}
impl ExecutionContext {
    pub fn new(options: ExecutionOptions, cancel: Arc<AtomicBool>) -> Result<Self> {
        options.validate()?;
        Ok(Self {
            workspace: Arc::new(storage::Workspace::new(options.temp_dir.as_deref())?),
            options,
            limits: RuntimeLimits::configured()?,
            cancel,
        })
    }
    pub fn check(&self) -> Result<()> {
        if self.cancel.load(Ordering::Relaxed) {
            bail!(ExecutionError::Cancelled);
        }
        self.workspace.check_budget(self.limits.temp_bytes)
    }
}

/// Fold ordered batches without concatenating the complete result. Callback failures
/// retain their typed error; Polars' stop flag is only the transport mechanism.
pub fn fold_batches<T, F>(plan: LazyFrame, ctx: &ExecutionContext, initial: T, fold: F) -> Result<T>
where
    T: Send + 'static,
    F: FnMut(&mut T, DataFrame) -> Result<()> + Send + 'static,
{
    ctx.check()?;
    let state = Arc::new(Mutex::new((Some(initial), fold, None::<anyhow::Error>)));
    let callback_state = state.clone();
    let control = ctx.clone();
    let sink = plan.sink_batches(
        PlanCallback::new(move |frame| {
            let mut state = callback_state
                .lock()
                .map_err(|_| PolarsError::ComputeError("Batch state unavailable".into()))?;
            if state.2.is_some() {
                return Ok(true);
            }
            let (value, f, error) = &mut *state;
            let result = control
                .check()
                .and_then(|_| f(value.as_mut().context("Batch value unavailable")?, frame));
            if let Err(e) = result {
                *error = Some(e);
                return Ok(true);
            }
            Ok(false)
        }),
        true,
        NonZeroUsize::new(ctx.options.batch_rows),
    )?;
    let result = sink.collect_with_engine(Engine::Streaming);
    let mut state = state
        .lock()
        .map_err(|_| anyhow!("Batch state unavailable"))?;
    if let Some(e) = state.2.take() {
        return Err(e);
    }
    result?;
    ctx.check()?;
    state.0.take().context("Batch value unavailable")
}
