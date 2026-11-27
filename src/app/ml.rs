//! On-demand desktop model training. Rust owns sources, jobs and artifacts.
mod data;
#[cfg(test)]
mod tests;
mod worker;

use super::{CassandraApp, projects};
use crate::execution::{
    ExecutionContext, ExecutionError, ExecutionMode, ExecutionOptions, SourceFingerprint,
    storage::{Publication, Workspace, canonical_target},
    unique_id,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{BufReader, Write},
    path::{Path, PathBuf},
    sync::{Arc, atomic::AtomicBool},
    time::{SystemTime, UNIX_EPOCH},
};

const PROTOCOL: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Task {
    Classification,
    Regression,
    Clustering,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(tag = "algorithm", rename_all = "snake_case")]
pub enum Model {
    LogisticRegression {
        c: f64,
    },
    Ridge {
        alpha: f64,
    },
    RandomForest {
        trees: u16,
        depth: u16,
    },
    LinearRegression {
        fit_intercept: bool,
    },
    Lasso {
        alpha: f64,
        max_iter: u16,
    },
    ElasticNet {
        alpha: f64,
        l1_ratio: f64,
        max_iter: u16,
    },
    DecisionTree {
        depth: u16,
        min_samples_leaf: u16,
    },
    ExtraTrees {
        trees: u16,
        depth: u16,
        min_samples_leaf: u16,
    },
    GradientBoosting {
        estimators: u16,
        depth: u16,
        learning_rate: f64,
        subsample: f64,
    },
    KNearestNeighbors {
        neighbors: u16,
        weights: NeighborWeights,
        p: u8,
    },
    SvmClassifier {
        c: f64,
        kernel: Kernel,
        gamma: Gamma,
        degree: u8,
    },
    SvmRegressor {
        c: f64,
        kernel: Kernel,
        gamma: Gamma,
        degree: u8,
        epsilon: f64,
    },
    GaussianNaiveBayes {
        var_smoothing: f64,
    },
    KMeans {
        clusters: u16,
    },
    GaussianMixture {
        clusters: u16,
    },
    MiniBatchKMeans {
        clusters: u16,
        batch_size: u16,
        max_iter: u16,
    },
    BisectingKMeans {
        clusters: u16,
        strategy: BisectingStrategy,
        max_iter: u16,
    },
    MeanShift {
        bandwidth: f64,
        bin_seeding: bool,
        max_iter: u16,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NeighborWeights {
    Uniform,
    Distance,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kernel {
    Linear,
    Rbf,
    Poly,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Gamma {
    Scale,
    Auto,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BisectingStrategy {
    BiggestInertia,
    LargestCluster,
}

impl Model {
    fn algorithm(self) -> &'static str {
        match self {
            Self::LogisticRegression { .. } => "logistic_regression",
            Self::Ridge { .. } => "ridge",
            Self::RandomForest { .. } => "random_forest",
            Self::LinearRegression { .. } => "linear_regression",
            Self::Lasso { .. } => "lasso",
            Self::ElasticNet { .. } => "elastic_net",
            Self::DecisionTree { .. } => "decision_tree",
            Self::ExtraTrees { .. } => "extra_trees",
            Self::GradientBoosting { .. } => "gradient_boosting",
            Self::KNearestNeighbors { .. } => "k_nearest_neighbors",
            Self::SvmClassifier { .. } => "svm_classifier",
            Self::SvmRegressor { .. } => "svm_regressor",
            Self::GaussianNaiveBayes { .. } => "gaussian_naive_bayes",
            Self::KMeans { .. } => "k_means",
            Self::GaussianMixture { .. } => "gaussian_mixture",
            Self::MiniBatchKMeans { .. } => "mini_batch_k_means",
            Self::BisectingKMeans { .. } => "bisecting_k_means",
            Self::MeanShift { .. } => "mean_shift",
        }
    }

    fn valid(self, task: Task) -> bool {
        match self {
            Self::LogisticRegression { c } => {
                task == Task::Classification && (0.001..=1000.).contains(&c)
            }
            Self::Ridge { alpha } => task == Task::Regression && (0.001..=1000.).contains(&alpha),
            Self::LinearRegression { .. } => task == Task::Regression,
            Self::Lasso { alpha, max_iter } => {
                task == Task::Regression
                    && (0.001..=1000.).contains(&alpha)
                    && (100..=10000).contains(&max_iter)
            }
            Self::ElasticNet {
                alpha,
                l1_ratio,
                max_iter,
            } => {
                task == Task::Regression
                    && (0.001..=1000.).contains(&alpha)
                    && (0.01..=1.).contains(&l1_ratio)
                    && (100..=10000).contains(&max_iter)
            }
            Self::RandomForest { trees, depth } => {
                task != Task::Clustering && (10..=200).contains(&trees) && (2..=16).contains(&depth)
            }
            Self::DecisionTree {
                depth,
                min_samples_leaf,
            } => {
                task != Task::Clustering
                    && (2..=16).contains(&depth)
                    && (1..=100).contains(&min_samples_leaf)
            }
            Self::ExtraTrees {
                trees,
                depth,
                min_samples_leaf,
            } => {
                task != Task::Clustering
                    && (10..=200).contains(&trees)
                    && (2..=16).contains(&depth)
                    && (1..=100).contains(&min_samples_leaf)
            }
            Self::GradientBoosting {
                estimators,
                depth,
                learning_rate,
                subsample,
            } => {
                task != Task::Clustering
                    && (10..=200).contains(&estimators)
                    && (1..=8).contains(&depth)
                    && (0.001..=1.).contains(&learning_rate)
                    && (0.1..=1.).contains(&subsample)
            }
            Self::KNearestNeighbors { neighbors, p, .. } => {
                task != Task::Clustering && (1..=100).contains(&neighbors) && (1..=2).contains(&p)
            }
            Self::SvmClassifier { c, degree, .. } => {
                task == Task::Classification
                    && (0.001..=1000.).contains(&c)
                    && (2..=5).contains(&degree)
            }
            Self::SvmRegressor {
                c, degree, epsilon, ..
            } => {
                task == Task::Regression
                    && (0.001..=1000.).contains(&c)
                    && (2..=5).contains(&degree)
                    && (0.001..=10.).contains(&epsilon)
            }
            Self::GaussianNaiveBayes { var_smoothing } => {
                task == Task::Classification && (1e-12..=1e-3).contains(&var_smoothing)
            }
            Self::KMeans { clusters } | Self::GaussianMixture { clusters } => {
                task == Task::Clustering && (2..=20).contains(&clusters)
            }
            Self::MiniBatchKMeans {
                clusters,
                batch_size,
                max_iter,
            } => {
                task == Task::Clustering
                    && (2..=20).contains(&clusters)
                    && (16..=8192).contains(&batch_size)
                    && (10..=1000).contains(&max_iter)
            }
            Self::BisectingKMeans {
                clusters, max_iter, ..
            } => {
                task == Task::Clustering
                    && (2..=20).contains(&clusters)
                    && (10..=1000).contains(&max_iter)
            }
            Self::MeanShift {
                bandwidth,
                max_iter,
                ..
            } => {
                task == Task::Clustering
                    && (0.01..=100.).contains(&bandwidth)
                    && (10..=1000).contains(&max_iter)
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Split {
    Random { test_percent: u8 },
    Temporal { test_percent: u8, column: String },
    Group { test_percent: u8, column: String },
}

impl Split {
    fn settings(&self) -> (u8, Option<&str>) {
        match self {
            Self::Random { test_percent } => (*test_percent, None),
            Self::Temporal {
                test_percent,
                column,
            }
            | Self::Group {
                test_percent,
                column,
            } => (*test_percent, Some(column)),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeyPair {
    left: String,
    right: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JoinKind {
    Left,
    Inner,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Cardinality {
    OneToOne,
    OneToMany,
    ManyToOne,
    ManyToMany,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JoinStep {
    source_id: String,
    how: JoinKind,
    cardinality: Cardinality,
    keys: Vec<KeyPair>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Combine {
    Append,
    Join {
        base_id: String,
        steps: Vec<JoinStep>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Request {
    pub sources: Vec<projects::CatalogEntry>,
    combine: Combine,
    task: Task,
    predictors: Vec<String>,
    target: Option<String>,
    split: Split,
    seed: u32,
    models: Vec<Model>,
}

impl Request {
    pub fn validate(&self) -> Result<()> {
        let valid_name = |name: &str| !name.is_empty() && name.len() <= 512;
        let mut source_ids = HashSet::new();
        ensure!(!self.sources.is_empty(), "Choose at least one source");
        for source in &self.sources {
            ensure!(
                safe_id(&source.id) && source_ids.insert(source.id.as_str()),
                "Invalid or repeated source ID"
            );
            source.read_options.validate()?;
        }
        ensure!(
            !self.predictors.is_empty()
                && self.predictors.len() <= 100
                && self.predictors.iter().all(|name| valid_name(name))
                && self.predictors.iter().collect::<HashSet<_>>().len() == self.predictors.len(),
            "Choose 1–100 distinct predictors"
        );
        let (percent, split_column) = self.split.settings();
        ensure!((10..=50).contains(&percent), "Test size must be 10–50%");
        ensure!(
            split_column
                .is_none_or(|name| valid_name(name) && !self.predictors.iter().any(|p| p == name)),
            "Choose a separate evaluation column"
        );
        match (self.task, self.target.as_deref()) {
            (Task::Clustering, None) => (),
            (Task::Classification | Task::Regression, Some(name))
                if valid_name(name)
                    && Some(name) != split_column
                    && !self.predictors.iter().any(|p| p == name) =>
            {
                ()
            }
            _ => bail!("Choose a target separate from the predictors and evaluation column"),
        }
        ensure!(
            !self.models.is_empty()
                && self.models.iter().all(|model| model.valid(self.task))
                && self
                    .models
                    .iter()
                    .map(|model| model.algorithm())
                    .collect::<HashSet<_>>()
                    .len()
                    == self.models.len(),
            "Choose models for the current task and provide valid hyperparameters"
        );
        if let Combine::Join { base_id, steps } = &self.combine {
            ensure!(
                source_ids.contains(base_id.as_str())
                    && !steps.is_empty()
                    && steps.len() + 1 == source_ids.len(),
                "Choose a base source and configure each join"
            );
            let mut joined = HashSet::from([base_id.as_str()]);
            for step in steps {
                ensure!(
                    source_ids.contains(step.source_id.as_str())
                        && !joined.contains(step.source_id.as_str()),
                    "Invalid join source"
                );
                ensure!(
                    !step.keys.is_empty() && step.keys.len() <= 16,
                    "Choose 1–16 key pairs for each join"
                );
                let mut left = HashSet::new();
                let mut right = HashSet::new();
                for pair in &step.keys {
                    let (id, name) = pair
                        .left
                        .split_once(':')
                        .context("Choose a left join key")?;
                    ensure!(
                        joined.contains(id)
                            && valid_name(name)
                            && valid_name(&pair.right)
                            && left.insert(&pair.left)
                            && right.insert(&pair.right),
                        "Join keys must be distinct and refer to the current sources"
                    );
                }
                joined.insert(step.source_id.as_str());
            }
            for name in self.columns() {
                let (id, name) = name
                    .split_once(':')
                    .context("Choose a column from a joined source")?;
                ensure!(
                    joined.contains(id) && valid_name(name),
                    "Invalid joined column"
                );
            }
        }
        Ok(())
    }

    fn columns(&self) -> impl Iterator<Item = &str> {
        self.predictors
            .iter()
            .map(String::as_str)
            .chain(self.target.as_deref())
            .chain(self.split.settings().1)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceRows {
    source_id: String,
    rows: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JoinRows {
    source_id: String,
    left_rows: u64,
    right_rows: u64,
    matched_left: u64,
    matched_right: u64,
    unmatched_left: u64,
    unmatched_right: u64,
    discarded_left: u64,
    discarded_right: u64,
    output_rows: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeatureKind {
    Numeric,
    Categorical,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Feature {
    name: String,
    kind: FeatureKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClusterCount {
    label: u16,
    count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Diagnostic {
    Classification {
        labels: Vec<String>,
        matrix: Vec<Vec<u64>>,
    },
    Regression {
        actual: Vec<f64>,
        predicted: Vec<f64>,
        residual: Vec<f64>,
    },
    Clustering {
        x: Vec<f64>,
        y: Vec<f64>,
        labels: Vec<u16>,
        components: u8,
        clusters: Vec<ClusterCount>,
        silhouette_rows: usize,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelResult {
    metrics: BTreeMap<String, Option<f64>>,
    diagnostic: Option<Diagnostic>,
    #[serde(default)]
    plots: Option<PlotData>,
    error: Option<String>,
    warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotFeature {
    name: String,
    values: Vec<Option<f64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotProjection {
    x: Vec<f64>,
    y: Vec<f64>,
    components: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportanceMethod {
    Impurity,
    AbsoluteCoefficient,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportanceFeature {
    name: String,
    value: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeatureImportance {
    method: ImportanceMethod,
    features: Vec<ImportanceFeature>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotData {
    features: Vec<PlotFeature>,
    actual: Option<Vec<f64>>,
    predicted: Vec<f64>,
    projection: Option<PlotProjection>,
    importance: Option<FeatureImportance>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrainingResult {
    train_rows: usize,
    test_rows: usize,
    excluded_rows: usize,
    features: Vec<Feature>,
    models: Vec<ModelResult>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Succeeded,
    Partial,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Summary {
    id: String,
    started_unix_ms: u64,
    task: Task,
    status: Status,
    models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Report {
    protocol: u32,
    summary: Summary,
    request: Request,
    fingerprints: Vec<SourceFingerprint>,
    snapshots: Vec<projects::StoredSource>,
    sources: Vec<SourceRows>,
    joins: Vec<JoinRows>,
    versions: BTreeMap<String, String>,
    training: Option<TrainingResult>,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Capabilities {
    available: bool,
    reason: Option<String>,
    protocol: u32,
}

pub fn capabilities(executable: &Path) -> Capabilities {
    let error = worker::probe(executable).err();
    Capabilities {
        available: error.is_none(),
        reason: error.map(|error| format!("{error:#}")),
        protocol: PROTOCOL,
    }
}

/// Standalone storage is owned by the current workbench, including queued work.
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
                    root.join("project.json").is_file(),
                    "Open a Cassandra project first"
                );
                projects::owned_path(root, Path::new("runs/ml"))
            }
            Self::Session(workspace) => Ok(workspace.path.clone()),
        }
    }

    pub fn list(&self) -> Result<Vec<Summary>> {
        let root = self.root()?;
        if !root.exists() {
            return Ok(vec![]);
        }
        let mut runs = vec![];
        for entry in fs::read_dir(&root)? {
            let entry = entry?;
            let id = entry.file_name().to_string_lossy().into_owned();
            if !entry.file_type()?.is_dir() || !safe_id(&id) {
                continue;
            }
            if let Ok(summary) = read_json::<Summary>(&entry.path().join("summary.json")) {
                if summary.id == id {
                    runs.push(summary);
                }
            }
        }
        runs.sort_by(|a, b| (b.started_unix_ms, &b.id).cmp(&(a.started_unix_ms, &a.id)));
        Ok(runs)
    }

    pub fn read(&self, id: &str) -> Result<Report> {
        let report: Report = read_json(&self.run_path(id)?.join("report.json"))?;
        ensure!(
            report.protocol == PROTOCOL && report.summary.id == id,
            "Unsupported ML report"
        );
        Ok(report)
    }

    fn run_path(&self, id: &str) -> Result<PathBuf> {
        ensure!(safe_id(id), "Invalid training run ID");
        let root = self.root()?;
        let directory = root.join(id);
        let resolved = canonical_target(&directory)?;
        ensure!(
            resolved == canonical_target(&root)?.join(id),
            "Invalid training run location"
        );
        Ok(directory)
    }

    pub fn export(&self, id: &str, index: usize, output: &Path) -> Result<()> {
        ensure!(
            output
                .extension()
                .is_some_and(|value| value.eq_ignore_ascii_case("zip")),
            "Choose a .zip output"
        );
        let report = self.read(id)?;
        let trained = report.training.context("The run has no trained models")?;
        let result = trained
            .models
            .get(index)
            .filter(|m| m.error.is_none())
            .context("The model is unavailable")?;
        let model = report
            .request
            .models
            .get(index)
            .context("Invalid model index")?;
        let target = canonical_target(output)?;
        ensure!(
            !target.starts_with(canonical_target(&self.root()?)?),
            "Choose an output outside the ML history directory"
        );
        for source in &report.request.sources {
            ensure!(
                target != canonical_target(&source.path)?,
                "Choose an output different from the input sources"
            );
        }
        let artifact = self.run_path(id)?.join(model_filename(index));
        let mut file = regular_file(&artifact)?;
        let ctx = ExecutionContext::new(Default::default(), Default::default())?;
        let publication = Publication::new(output)?;
        let mut zip = zip::ZipWriter::new(fs::File::create(&publication.staging)?);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        zip.start_file("model.skops", options)?;
        std::io::copy(&mut file, &mut zip)?;
        zip.start_file("metadata.json", options)?;
        serde_json::to_writer_pretty(
            &mut zip,
            &serde_json::json!({
                "protocol": PROTOCOL, "task": report.request.task, "model": model,
                "features": trained.features, "versions": report.versions, "metrics": result.metrics,
            }),
        )?;
        zip.start_file("README.txt", options)?;
        zip.write_all(include_bytes!("ml/export-readme.txt"))?;
        zip.finish()?.sync_all()?;
        publication.publish(&ctx)
    }
}

fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 120
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
}

fn regular_file(path: &Path) -> Result<fs::File> {
    ensure!(
        fs::symlink_metadata(path)?.is_file(),
        "Expected a regular ML artifact"
    );
    Ok(fs::File::open(path)?)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let file = regular_file(path)?;
    ensure!(
        file.metadata()?.len() <= 2 * 1024 * 1024,
        "ML report exceeds its size limit"
    );
    Ok(serde_json::from_reader(BufReader::new(file))?)
}

fn model_filename(index: usize) -> String {
    format!("model-{index}.skops")
}

impl CassandraApp {
    pub fn train_ml(
        &self,
        request: Request,
        store: Store,
        executable: &Path,
        cancel: Arc<AtomicBool>,
        mut progress: impl FnMut(&str, Option<usize>),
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
                task: request.task,
                status: Status::Failed,
                models: request
                    .models
                    .iter()
                    .map(|model| model.algorithm().to_owned())
                    .collect(),
            },
            request,
            fingerprints: vec![],
            snapshots: vec![],
            sources: vec![],
            joins: vec![],
            versions: BTreeMap::new(),
            training: None,
            error: None,
        };
        let outcome = (|| -> Result<()> {
            progress("preparing", None);
            report.fingerprints = data::fingerprints(&report.request)?;
            let mut paths: BTreeMap<_, _> = report
                .fingerprints
                .iter()
                .map(|f| (f.path.clone(), f.path.clone()))
                .collect();
            if let Store::Project { root, default_mode } = &store {
                let project = self.open_project(root)?.project;
                if project.storage_mode.unwrap_or(*default_mode) == projects::StorageMode::Snapshots
                {
                    let bytes = report
                        .fingerprints
                        .iter()
                        .filter(|f| paths.contains_key(&f.path))
                        .fold(BTreeMap::new(), |mut sizes, f| {
                            sizes.insert(&f.path, f.bytes);
                            sizes
                        });
                    ensure!(
                        bytes.values().copied().fold(0u64, u64::saturating_add)
                            <= ctx.limits.temp_bytes,
                        "Combined snapshot sources exceed the disk budget"
                    );
                    for fingerprint in &report.fingerprints {
                        if paths.get(&fingerprint.path) != Some(&fingerprint.path) {
                            continue;
                        }
                        let stored = self.snapshot_source(root, &fingerprint.path, &ctx)?;
                        fingerprint.verify()?;
                        paths.insert(fingerprint.path.clone(), stored.snapshot.clone());
                        report.snapshots.push(stored);
                    }
                }
            }
            data::prepare(&ctx, &mut report, &paths)?;
            let (versions, training) =
                worker::train(executable, &ctx, &report.request, &mut progress)?;
            report.versions = versions;
            let succeeded = training
                .models
                .iter()
                .filter(|model| model.error.is_none())
                .count();
            report.summary.status = if succeeded == training.models.len() {
                Status::Succeeded
            } else if succeeded > 0 {
                Status::Partial
            } else {
                report.error =
                    Some("All selected models failed. See the individual model results.".into());
                Status::Failed
            };
            report.training = Some(training);
            ctx.check()
        })();
        if let Err(error) = outcome {
            report.summary.status =
                if matches!(error.downcast_ref(), Some(ExecutionError::Cancelled)) {
                    Status::Cancelled
                } else {
                    Status::Failed
                };
            report.error = Some(format!("{error:#}"));
            report.training = None;
        }
        let destination = store.run_path(&report.summary.id)?;
        let publication = Publication::directory(&destination)?;
        fs::create_dir(&publication.staging)?;
        if let Some(training) = &report.training {
            for (index, model) in training.models.iter().enumerate() {
                if model.error.is_none() {
                    let name = model_filename(index);
                    let artifact = ctx.workspace.path.join(&name);
                    regular_file(&artifact)?;
                    fs::copy(artifact, publication.staging.join(name))?;
                }
            }
        }
        serde_json::to_writer(
            fs::File::create(publication.staging.join("summary.json"))?,
            &report.summary,
        )?;
        serde_json::to_writer(
            fs::File::create(publication.staging.join("report.json"))?,
            &report,
        )?;
        // Persist the terminal report even when the training cancellation token is set.
        publication.publish(&ExecutionContext::new(
            Default::default(),
            Default::default(),
        )?)?;
        Ok(report)
    }
}

impl Report {
    /// Match the native job manager's existing terminal payload conventions.
    pub fn job_payload(&self) -> serde_json::Value {
        let failed = matches!(self.summary.status, Status::Failed);
        serde_json::json!({
            "failed": failed,
            "run": {
                "status": self.summary.status,
                "error": self.error.as_ref().map(|message| serde_json::json!({
                    "code": "ml_training_failed", "message": message,
                })),
            },
            "report": self,
        })
    }
}
