use super::{CassandraApp, projects};
use crate::execution::{
    ExecutionContext, ExecutionError, ExecutionMode, ExecutionOptions, source,
    storage::{self, Publication, Workspace, canonical_target},
    unique_id,
};
use anyhow::{Context, Result, ensure};
use polars::prelude::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, atomic::AtomicBool},
    time::{SystemTime, UNIX_EPOCH},
};

mod scoring;
mod worker;
pub use scoring::Scoring;
pub use worker::capabilities;
#[cfg(test)]
mod tests;

const PROTOCOL: u32 = 1;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Engine {
    Pytorch,
    Tensorflow,
}

impl Engine {
    pub fn name(self) -> &'static str {
        match self {
            Self::Pytorch => "pytorch",
            Self::Tensorflow => "tensorflow",
        }
    }

    fn model_file(self) -> &'static str {
        match self {
            Self::Pytorch => "model.pt",
            Self::Tensorflow => "model.keras",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Task {
    Classification,
    Regression,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Activation {
    Relu,
    Tanh,
    Sigmoid,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Optimizer {
    Adam,
    Sgd,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Layer {
    units: usize,
    activation: Activation,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Training {
    optimizer: Optimizer,
    learning_rate: f64,
    epochs: usize,
    batch_size: usize,
    seed: u32,
    validation_percent: u8,
    test_percent: u8,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum KMeansInitialization {
    KMeansPlusPlus,
    Random,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum ClusterFeatures {
    Distances,
    Membership,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct KMeansOptions {
    clusters: usize,
    initialization: KMeansInitialization,
    features: ClusterFeatures,
    max_iterations: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct EarlyStoppingOptions {
    patience: usize,
    min_delta: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct OverfittingOptions {
    dropout_rate: f64,
    l2: f64,
    early_stopping: Option<EarlyStoppingOptions>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct DataOptions {
    k_means: Option<KMeansOptions>,
    overfitting: Option<OverfittingOptions>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Request {
    pub engine: Engine,
    device: String,
    task: Task,
    source: projects::CatalogEntry,
    predictors: Vec<String>,
    target: String,
    hidden_layers: Vec<Layer>,
    training: Training,
    #[serde(skip_serializing_if = "Option::is_none")]
    data_options: Option<DataOptions>,
}

fn cuda_index(device: &str) -> Option<u8> {
    let value = device.strip_prefix("cuda:")?;
    let index: u8 = value.parse().ok()?;
    (index.to_string() == value).then_some(index)
}

impl Request {
    fn k_means(&self) -> Option<&KMeansOptions> {
        self.data_options.as_ref()?.k_means.as_ref()
    }

    fn overfitting(&self) -> Option<&OverfittingOptions> {
        self.data_options.as_ref()?.overfitting.as_ref()
    }

    fn early_stopping(&self) -> Option<&EarlyStoppingOptions> {
        self.overfitting()?.early_stopping.as_ref()
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.source.path.is_absolute()
                && self
                    .source
                    .fingerprint
                    .as_ref()
                    .is_some_and(|fp| fp.path == self.source.path),
            "Inspect a catalog source before training"
        );
        self.source.read_options.validate()?;
        ensure!(
            (1..=128).contains(&self.predictors.len())
                && !self.target.is_empty()
                && self
                    .predictors
                    .iter()
                    .all(|name| !name.is_empty() && name != &self.target)
                && self.predictors.iter().collect::<HashSet<_>>().len() == self.predictors.len(),
            "Choose 1–128 unique predictors and a separate target"
        );
        ensure!(
            matches!(self.device.as_str(), "auto" | "cpu")
                || (self.engine == Engine::Pytorch && cuda_index(&self.device).is_some()),
            "The selected device does not support this engine"
        );
        ensure!(
            (1..=8).contains(&self.hidden_layers.len())
                && self
                    .hidden_layers
                    .iter()
                    .all(|layer| (1..=256).contains(&layer.units)),
            "Choose 1–8 hidden layers with 1–256 units each"
        );
        let train = &self.training;
        ensure!(
            train.learning_rate.is_finite()
                && train.learning_rate > 0.0
                && train.learning_rate <= 1.0
                && (1..=200).contains(&train.epochs)
                && (1..=512).contains(&train.batch_size),
            "Choose 1–200 epochs, batches of 1–512 and a learning rate greater than 0 and at most 1"
        );
        ensure!(
            (5..=40).contains(&train.validation_percent)
                && (5..=40).contains(&train.test_percent)
                && train.validation_percent + train.test_percent <= 50,
            "Validation and test must each use 5–40% and together use at most 50%"
        );
        if let Some(k_means) = self.k_means() {
            ensure!(
                (2..=32).contains(&k_means.clusters) && (1..=100).contains(&k_means.max_iterations),
                "K-means needs 2–32 clusters and 1–100 iterations"
            );
        }
        if let Some(overfitting) = self.overfitting() {
            ensure!(
                (0.0..=0.9).contains(&overfitting.dropout_rate)
                    && (0.0..=1.0).contains(&overfitting.l2),
                "Dropout must be between 0 and 0.9 and L2 between 0 and 1"
            );
        }
        if let Some(early) = self.early_stopping() {
            ensure!(
                (1..=200).contains(&early.patience)
                    && early.min_delta.is_finite()
                    && early.min_delta >= 0.0,
                "Early stopping needs 1–200 patience epochs and a finite non-negative minimum improvement"
            );
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Device {
    id: String,
    label: String,
}

impl Device {
    fn valid(&self, engine: Engine) -> bool {
        !self.label.is_empty()
            && self.label.len() <= 256
            && (self.id == "cpu" || (engine == Engine::Pytorch && cuda_index(&self.id).is_some()))
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Capabilities {
    engine: Engine,
    version: Option<String>,
    devices: Vec<Device>,
    error: Option<String>,
    data_techniques: bool,
    #[serde(default)]
    text_predictors: bool,
    #[serde(default)]
    scoring: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Partitions {
    train_rows: usize,
    validation_rows: usize,
    test_rows: usize,
    excluded_rows: usize,
    labels: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Epoch {
    pub epoch: usize,
    train_loss: f64,
    validation_loss: f64,
    train_score: f64,
    validation_score: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Progress {
    Device {
        device: Device,
    },
    Prepared {
        #[serde(flatten)]
        partitions: Partitions,
    },
    Epoch {
        #[serde(flatten)]
        point: Epoch,
    },
    Evaluating,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Evaluation {
    Classification {
        accuracy: f64,
        macro_f1: f64,
        matrix: Vec<Vec<u64>>,
    },
    Regression {
        mae: f64,
        rmse: f64,
        points: Vec<[f64; 2]>,
    },
}

#[derive(Debug, Deserialize, Serialize)]
struct Preprocessing {
    mean: Vec<f64>,
    scale: Vec<f64>,
    target_mean: f64,
    target_scale: f64,
    /// Aligned with the predictors: the one-hot categories of each text
    /// predictor, or null for a numeric one. Absent when all are numeric.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    categories: Option<Vec<Option<Vec<String>>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    k_means: Option<FittedKMeans>,
}

pub(super) const MAX_CATEGORIES: usize = 32;
pub(super) const MAX_INPUT_WIDTH: usize = 512;

impl Preprocessing {
    /// Network input width before K-means features.
    fn encoded_width(&self, predictors: usize) -> usize {
        match &self.categories {
            None => predictors,
            Some(columns) => columns
                .iter()
                .map(|values| values.as_ref().map_or(1, Vec::len))
                .sum(),
        }
    }

    fn is_text(&self, index: usize) -> bool {
        self.categories
            .as_ref()
            .and_then(|columns| columns.get(index))
            .is_some_and(Option::is_some)
    }
}

#[derive(Debug, Deserialize, Serialize)]
struct FittedKMeans {
    centers: Vec<Vec<f64>>,
    features: ClusterFeatures,
}

#[derive(Debug, Deserialize, Serialize)]
struct ModelSelection {
    best_epoch: usize,
    stopped_early: bool,
}

#[derive(Debug, Deserialize, Serialize)]
struct Outcome {
    evaluation: Evaluation,
    weights: Vec<Vec<Vec<f64>>>,
    preprocessing: Preprocessing,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<ModelSelection>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Status {
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Summary {
    pub id: String,
    started_unix_ms: u64,
    engine: Engine,
    task: Task,
    status: Status,
    source_alias: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Report {
    protocol: u32,
    summary: Summary,
    request: Request,
    snapshot: Option<projects::StoredSource>,
    version: Option<String>,
    device: Option<Device>,
    partitions: Option<Partitions>,
    epochs: Vec<Epoch>,
    outcome: Option<Outcome>,
    error: Option<String>,
    error_code: Option<String>,
}

impl Report {
    pub fn engine(&self) -> Engine {
        self.request.engine
    }

    pub fn job_payload(&self) -> serde_json::Value {
        serde_json::json!({
            "failed": self.summary.status == Status::Failed,
            "run": {
                "id": self.summary.id,
                "status": self.summary.status,
                "error": self.error.as_ref().map(|message| serde_json::json!({
                    "code": self.error_code, "message": message,
                })),
            }
        })
    }
}

#[derive(Clone)]
pub enum Store {
    Project {
        root: PathBuf,
        default_mode: projects::StorageMode,
    },
    Session(Arc<Workspace>),
}

impl Store {
    fn root(&self) -> Result<PathBuf> {
        match self {
            Self::Project { root, .. } => {
                ensure!(
                    root.is_absolute() && root.join("project.json").is_file(),
                    "Open a Cassandra project first"
                );
                projects::owned_path(root, Path::new("runs/neural-network"))
            }
            Self::Session(workspace) => Ok(workspace.path.clone()),
        }
    }

    fn run_path(&self, id: &str) -> Result<PathBuf> {
        ensure!(
            !id.is_empty()
                && id.len() <= 120
                && id.bytes().all(|byte| byte.is_ascii_digit() || byte == b'-'),
            "Invalid neural run ID"
        );
        let root = self.root()?;
        let path = root.join(id);
        ensure!(
            canonical_target(&path)? == canonical_target(&root)?.join(id),
            "Invalid neural run location"
        );
        Ok(path)
    }

    pub fn list(&self) -> Result<Vec<Summary>> {
        let root = self.root()?;
        if !root.exists() {
            return Ok(vec![]);
        }
        let mut summaries = Vec::new();
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let id = entry.file_name().to_string_lossy().into_owned();
            if let Ok(path) = self.run_path(&id)
                && let Ok(summary) = read_json::<Summary>(&path.join("summary.json"))
                && summary.id == id
            {
                summaries.push(summary);
            }
        }
        summaries
            .sort_unstable_by(|a, b| (b.started_unix_ms, &b.id).cmp(&(a.started_unix_ms, &a.id)));
        summaries.truncate(100);
        Ok(summaries)
    }

    pub fn read(&self, id: &str) -> Result<Report> {
        let report: Report = read_json(&self.run_path(id)?.join("report.json"))?;
        ensure!(
            report.protocol == PROTOCOL && report.summary.id == id,
            "Unsupported neural report"
        );
        Ok(report)
    }

    pub fn export(&self, id: &str, output: &Path) -> Result<()> {
        ensure!(
            output.is_absolute()
                && output
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("zip")),
            "Choose an absolute .zip output path"
        );
        let report = self.read(id)?;
        let outcome = report
            .outcome
            .as_ref()
            .context("This run has no trained model")?;
        ensure!(
            report.summary.status == Status::Succeeded,
            "This run has no trained model"
        );
        let target = canonical_target(output)?;
        ensure!(
            !target.starts_with(canonical_target(&self.root()?)?),
            "Choose a destination outside the neural run directory"
        );
        let name = report.summary.engine.model_file();
        let mut model = regular_file(&self.run_path(id)?.join(name))?;
        let publication = Publication::new(output)?;
        let mut zip = ::zip::ZipWriter::new(File::create(&publication.staging)?);
        let options = ::zip::write::SimpleFileOptions::default();
        zip.start_file(name, options)?;
        std::io::copy(&mut model, &mut zip)?;
        zip.start_file("metadata.json", options)?;
        serde_json::to_writer_pretty(
            &mut zip,
            &serde_json::json!({
                "protocol": PROTOCOL, "engine": report.summary.engine, "version": report.version,
                "task": report.request.task, "hidden_layers": report.request.hidden_layers,
                "predictors": report.request.predictors, "target": report.request.target,
                "labels": report.partitions.as_ref().map(|value| &value.labels),
                "data_options": report.request.data_options,
                "preprocessing": outcome.preprocessing,
            }),
        )?;
        zip.start_file("README.txt", options)?;
        use std::io::Write;
        zip.write_all(include_bytes!("neural/export-readme.txt"))?;
        zip.finish()?.sync_all()?;
        publication.publish_new(&ExecutionContext::new(
            Default::default(),
            Default::default(),
        )?)
    }
}

fn regular_file(path: &Path) -> Result<File> {
    ensure!(
        fs::symlink_metadata(path)?.file_type().is_file(),
        "Expected a regular file"
    );
    Ok(File::open(path)?)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let file = regular_file(path)?;
    ensure!(
        file.metadata()?.len() <= python_worker_limit(),
        "Neural report exceeds its size limit"
    );
    Ok(serde_json::from_reader(
        file.take(python_worker_limit() + 1),
    )?)
}

fn python_worker_limit() -> u64 {
    super::python_worker::MAX_FRAME as u64
}

impl CassandraApp {
    pub fn train_neural(
        &self,
        request: Request,
        store: Store,
        executable: &Path,
        cancel: Arc<AtomicBool>,
        mut progress: impl FnMut(&Progress),
    ) -> Result<Report> {
        request.validate()?;
        let ctx = ExecutionContext::new(
            ExecutionOptions {
                mode: ExecutionMode::Chunked,
                ..Default::default()
            },
            cancel,
        )?;
        let mut report = Report {
            protocol: PROTOCOL,
            summary: Summary {
                id: unique_id(),
                started_unix_ms: SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64,
                engine: request.engine,
                task: request.task,
                status: Status::Failed,
                source_alias: request.source.alias.clone(),
            },
            request,
            snapshot: None,
            version: None,
            device: None,
            partitions: None,
            epochs: vec![],
            outcome: None,
            error: None,
            error_code: None,
        };
        let destination = store.run_path(&report.summary.id)?;
        let outcome = (|| -> Result<()> {
            ctx.check()?;
            let fingerprint = report
                .request
                .source
                .fingerprint
                .as_ref()
                .context("Missing source fingerprint")?;
            fingerprint.verify()?;
            if let Store::Project { root, default_mode } = &store {
                let project = self.registered_source(root, &report.request.source)?;
                if project.storage_mode.unwrap_or(*default_mode) == projects::StorageMode::Snapshots
                {
                    report.snapshot = Some(self.snapshot_source(root, &fingerprint.path, &ctx)?);
                    fingerprint.verify()?;
                }
            }
            let path = report
                .snapshot
                .as_ref()
                .map_or(fingerprint.path.as_path(), |snapshot| {
                    snapshot.snapshot.as_path()
                });
            let (rows, text) = prepare(&ctx, &report.request, path)?;
            if report.snapshot.is_none() {
                fingerprint.verify()?;
            }
            worker::train(executable, &ctx, &mut report, rows, &text, &mut progress)?;
            ctx.check()
        })();
        match outcome {
            Ok(()) => report.summary.status = Status::Succeeded,
            Err(error) => {
                let execution = error.downcast_ref::<ExecutionError>();
                if matches!(execution, Some(ExecutionError::Cancelled)) {
                    report.summary.status = Status::Cancelled;
                }
                report.error = Some(format!("{error:#}"));
                report.error_code = Some(
                    execution
                        .map_or("neural_training_failed", ExecutionError::code)
                        .into(),
                );
                report.outcome = None;
            }
        }
        let publication = Publication::directory(&destination)?;
        fs::create_dir(&publication.staging)?;
        if report.outcome.is_some() {
            let name = report.request.engine.model_file();
            let artifact = ctx.workspace.path.join(name);
            ensure!(
                regular_file(&artifact)?.metadata()?.len() > 0,
                "The trained model is empty"
            );
            fs::copy(artifact, publication.staging.join(name))?;
        }
        serde_json::to_writer(
            File::create(publication.staging.join("summary.json"))?,
            &report.summary,
        )?;
        serde_json::to_writer(
            File::create(publication.staging.join("report.json"))?,
            &report,
        )?;
        publication.publish(&ExecutionContext::new(
            Default::default(),
            Default::default(),
        )?)?;
        Ok(report)
    }
}

fn is_text(dtype: &DataType) -> bool {
    dtype.is_string() || dtype.is_categorical() || dtype.is_enum()
}

fn is_numeric(dtype: &DataType) -> bool {
    dtype.is_primitive_numeric() || dtype == &DataType::Boolean
}

/// Text predictors and targets are projected as plain strings.
fn as_written(name: &str, dtype: &DataType) -> Expr {
    if dtype.is_categorical() || dtype.is_enum() {
        col(name).cast(DataType::String)
    } else {
        col(name)
    }
}

/// Write the selected columns to data.parquet and report which predictors are text.
fn prepare(ctx: &ExecutionContext, request: &Request, path: &Path) -> Result<(u64, Vec<bool>)> {
    let mut scan = source::prepare_with_options(path, ctx, Some(&request.source.read_options))?;
    let schema = scan.collect_schema()?;
    let mut text = Vec::with_capacity(request.predictors.len());
    let mut projection = Vec::with_capacity(request.predictors.len() + 1);
    for name in &request.predictors {
        let dtype = schema
            .get(name)
            .with_context(|| format!("Missing predictor {name}"))?;
        ensure!(
            is_numeric(dtype) || is_text(dtype),
            "Predictor {name} must be numeric, boolean or text"
        );
        text.push(is_text(dtype));
        projection.push(as_written(name, dtype));
    }
    let dtype = schema
        .get(&request.target)
        .context("Missing target column")?;
    match request.task {
        Task::Classification => ensure!(
            dtype.is_integer() || dtype == &DataType::Boolean || is_text(dtype),
            "Classification requires a text, boolean or integer target"
        ),
        Task::Regression => ensure!(
            dtype.is_primitive_numeric(),
            "Regression requires a numeric target"
        ),
    }
    projection.push(as_written(&request.target, dtype));
    let rows = storage::parquet(
        scan.select(projection),
        &ctx.workspace.path.join("data.parquet"),
        "uncompressed",
        ctx,
    )?;
    Ok((rows, text))
}
