//! Application use cases shared by command-line and desktop adapters.
//!
//! This module deliberately exposes plain Rust request/response values instead
//! of depending on Tauri or a particular UI framework.

use anyhow::{Context, Result, anyhow, bail};
use polars::prelude::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use crate::{
    core::{formats::FileFormat, loader::load_data},
    eda::stats::{
        compute_categorical_stats, compute_correlation_details, compute_numeric_stats,
        is_numeric_dtype,
    },
    engine::{
        pipeline::{PipelineConfig, PipelineEngine},
        quality::{Contract, QualityEngine, QualityReport},
        sink::SinkEngine,
        sql::SqlEngine,
    },
};

pub mod chart;
pub mod comparison;
pub mod contracts;
pub mod database;
mod exploration;
pub mod ml;
pub mod neural;
pub mod projects;
mod python_worker;
pub mod relationships;
pub mod scatter;
pub mod selection;
pub mod sources;
pub mod sql_schema;
pub mod v2;

const DEFAULT_PREVIEW_SIZE: usize = 100;
const MAX_PREVIEW_SIZE: usize = 1_000;
const MAX_PREVIEW_COLUMNS: usize = 100;
const MAX_PREVIEW_CELL_CHARS: usize = 256;

#[derive(Clone, Default)]
pub struct CassandraApp {
    frames: Arc<Mutex<HashMap<String, DataFrame>>>,
    disk_frames: Arc<Mutex<HashMap<String, v2::DiskSession>>>,
    run_reports: Arc<Mutex<Vec<v2::RunReport>>>,
    next_id: Arc<AtomicU64>,
    project_writes: Arc<Mutex<()>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnProfile {
    pub name: String,
    pub data_type: String,
    pub null_count: usize,
    pub null_percent: f64,
    #[serde(default)]
    pub non_finite_count: usize,
    pub unique_count: Option<usize>,
    pub mean: Option<f64>,
    pub std: Option<f64>,
    pub min: Option<f64>,
    pub q25: Option<f64>,
    pub median: Option<f64>,
    pub q75: Option<f64>,
    pub max: Option<f64>,
    pub skewness: Option<f64>,
    pub kurtosis: Option<f64>,
    pub count: Option<usize>,
    pub top_value: Option<String>,
    pub top_frequency: Option<usize>,
    pub value_counts: Vec<ValueFrequency>,
    pub histogram: Option<HistogramProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValueFrequency {
    pub value: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistogramProfile {
    pub edges: Vec<f64>,
    pub counts: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DataPreview {
    pub dataset_id: String,
    pub row_count: usize,
    pub column_names: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub offset: usize,
    pub total_rows: usize,
    pub total_columns: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatasetSummary {
    pub dataset_id: String,
    pub path: String,
    pub row_count: usize,
    pub column_count: usize,
    pub duplicate_rows: usize,
    pub columns: Vec<ColumnProfile>,
    pub missingness: MissingnessProfile,
    pub correlation: Option<CorrelationProfile>,
    pub pairplot: Option<ScatterMatrixProfile>,
    pub preview: DataPreview,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MissingnessProfile {
    pub columns: Vec<String>,
    pub sampled_rows: Vec<Vec<bool>>,
    pub total_missing_cells: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CorrelationProfile {
    pub columns: Vec<String>,
    pub values: Vec<Vec<f64>>,
    #[serde(default)]
    pub defined: Vec<Vec<bool>>,
    #[serde(default)]
    pub pair_counts: Vec<Vec<usize>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterMatrixProfile {
    pub columns: Vec<String>,
    pub values: Vec<Vec<Option<f64>>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SqlTableInput {
    pub name: String,
    pub path: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_options: Option<crate::core::source_options::SourceReadOptions>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EdaRequest {
    pub dataset_id: String,
    pub report_path: Option<PathBuf>,
    pub interactive_report_path: Option<PathBuf>,
    pub plots_directory: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EdaResult {
    pub dataset_id: String,
    pub row_count: usize,
    pub column_count: usize,
    pub duplicate_rows: usize,
    pub numeric_columns: usize,
    pub categorical_columns: usize,
    pub report_path: Option<String>,
    pub interactive_report_path: Option<String>,
    pub plots_directory: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryRequest {
    pub query: String,
    #[serde(default)]
    pub tables: Vec<SqlTableInput>,
    pub output_path: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryResult {
    pub preview: DataPreview,
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValidationResult {
    pub report: QualityReport,
    pub strict: bool,
    pub failed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertRequest {
    pub input: PathBuf,
    pub output: PathBuf,
    #[serde(default = "default_target")]
    pub target: String,
    #[serde(default = "default_compression")]
    pub compression: String,
    #[serde(default)]
    pub partition_by: Vec<String>,
}

fn default_target() -> String {
    "parquet".to_owned()
}
fn default_compression() -> String {
    "snappy".to_owned()
}

fn check_cancelled(cancelled: &impl Fn() -> bool) -> Result<()> {
    if cancelled() {
        bail!(crate::execution::ExecutionError::Cancelled);
    }
    Ok(())
}

impl CassandraApp {
    fn new_id(&self) -> String {
        format!(
            "result-{}",
            self.next_id.fetch_add(1, Ordering::Relaxed) + 1
        )
    }

    /// Load a local dataset and return a bounded preview and profile summary.
    pub fn open_dataset(&self, path: &Path, preview_size: Option<usize>) -> Result<DatasetSummary> {
        require_legacy_memory(std::slice::from_ref(&path.to_path_buf()))?;
        let frame = load_data(path, None)?;
        let id = self.new_id();
        let summary = summarize_frame(
            &id,
            path.display().to_string(),
            &frame,
            preview_size.unwrap_or(DEFAULT_PREVIEW_SIZE),
        )?;
        self.frames
            .lock()
            .map_err(|_| anyhow!("Dataset store is unavailable"))?
            .insert(id, frame);
        Ok(summary)
    }

    pub fn preview(&self, dataset_id: &str, offset: usize, limit: usize) -> Result<DataPreview> {
        let disk = self
            .disk_frames
            .lock()
            .map_err(|_| anyhow!("Dataset store is unavailable"))?
            .get(dataset_id)
            .cloned();
        if let Some(session) = disk {
            return session.preview(dataset_id, offset, limit);
        }
        let frames = self
            .frames
            .lock()
            .map_err(|_| anyhow!("Dataset store is unavailable"))?;
        let frame = frames
            .get(dataset_id)
            .ok_or_else(|| anyhow!("Dataset session '{dataset_id}' was not found"))?;
        frame_preview(dataset_id, frame, offset, limit)
    }

    pub fn close_dataset(&self, dataset_id: &str) -> Result<()> {
        self.disk_frames
            .lock()
            .map_err(|_| anyhow!("Dataset store is unavailable"))?
            .remove(dataset_id);
        self.frames
            .lock()
            .map_err(|_| anyhow!("Dataset store is unavailable"))?
            .remove(dataset_id);
        Ok(())
    }

    pub fn run_eda(&self, request: &EdaRequest) -> Result<EdaResult> {
        self.run_eda_with_cancel(request, || false)
    }

    pub fn run_eda_with_cancel(
        &self,
        request: &EdaRequest,
        cancelled: impl Fn() -> bool,
    ) -> Result<EdaResult> {
        let frame = {
            let frames = self
                .frames
                .lock()
                .map_err(|_| anyhow!("Dataset store is unavailable"))?;
            frames
                .get(&request.dataset_id)
                .cloned()
                .ok_or_else(|| anyhow!("Dataset session '{}' was not found", request.dataset_id))?
        };
        let (rows, columns) = frame.shape();
        let numeric_columns = frame
            .columns()
            .iter()
            .filter(|c| is_numeric_dtype(c.dtype()))
            .count();
        let duplicates = rows.saturating_sub(
            frame
                .unique::<Vec<String>, String>(None, UniqueKeepStrategy::First, None)?
                .height(),
        );

        check_cancelled(&cancelled)?;
        if let Some(path) = &request.plots_directory {
            fs::create_dir_all(path)?;
            crate::eda::plots::correlation_and_heatmap(&frame, Some(path))?;
            check_cancelled(&cancelled)?;
            crate::eda::plots::additional_visualizations(&frame, Some(path))?;
        }
        check_cancelled(&cancelled)?;
        if let Some(path) = &request.report_path {
            crate::eda::report::generate_automated_report(&frame, path)?;
        }
        check_cancelled(&cancelled)?;
        if let Some(path) = &request.interactive_report_path {
            crate::eda::interactive::generate_interactive_report(&frame, path)?;
        }
        Ok(EdaResult {
            dataset_id: request.dataset_id.clone(),
            row_count: rows,
            column_count: columns,
            duplicate_rows: duplicates,
            numeric_columns,
            categorical_columns: columns.saturating_sub(numeric_columns),
            report_path: request
                .report_path
                .as_ref()
                .map(|p| p.display().to_string()),
            interactive_report_path: request
                .interactive_report_path
                .as_ref()
                .map(|p| p.display().to_string()),
            plots_directory: request
                .plots_directory
                .as_ref()
                .map(|p| p.display().to_string()),
        })
    }

    pub fn execute_query(&self, request: &QueryRequest) -> Result<QueryResult> {
        let workflow = v2::WorkflowRequestV2 {
            options: Default::default(),
            workflow: v2::WorkflowV2::Query {
                request: request.clone(),
            },
        };
        if self.inspect_workflow(&workflow)?.resolved_mode
            == crate::execution::ExecutionMode::Chunked
        {
            let response = self.run_workflow_v2(workflow, Default::default())?;
            if response.failed {
                bail!(
                    "{}",
                    response
                        .run
                        .error
                        .map(|e| e.message)
                        .unwrap_or_else(|| "Query failed".into())
                );
            }
            if let Some(v2::WorkflowPayloadV2::Query {
                preview,
                output_path,
            }) = response.result
            {
                return Ok(QueryResult {
                    preview,
                    output_path,
                });
            }
            bail!("Query result missing");
        }
        let frame = self.execute_query_frame(request)?;
        let id = self.new_id();
        let preview = frame_preview(&id, &frame, 0, DEFAULT_PREVIEW_SIZE)?;
        self.frames
            .lock()
            .map_err(|_| anyhow!("Dataset store is unavailable"))?
            .insert(id, frame);
        Ok(QueryResult {
            preview,
            output_path: request
                .output_path
                .as_ref()
                .map(|p| p.display().to_string()),
        })
    }

    pub fn execute_query_frame(&self, request: &QueryRequest) -> Result<DataFrame> {
        let mut paths = request
            .tables
            .iter()
            .map(|t| t.path.clone())
            .collect::<Vec<_>>();
        paths.extend(SqlEngine::referenced_paths(&request.query)?);
        require_legacy_memory(&paths)?;
        let mut engine = SqlEngine::new();
        for table in &request.tables {
            if table.name.trim().is_empty() {
                bail!("SQL table name cannot be empty");
            }
            if let Some(options) = &table.read_options {
                engine.register_table(
                    &table.name,
                    crate::core::loader::load_data_with_options(&table.path, None, Some(options))?,
                );
            } else {
                engine.register_file(&table.name, &table.path)?;
            }
        }
        let mut frame = engine.execute(&request.query)?;
        if let Some(path) = &request.output_path {
            write_by_extension(&mut frame, path)?;
        }
        Ok(frame)
    }

    pub fn validate(
        &self,
        dataset_path: &Path,
        rules_path: &Path,
        strict: bool,
    ) -> Result<ValidationResult> {
        if crate::execution::inspect(&[dataset_path.to_path_buf()], &Default::default())?
            .resolved_mode
            == crate::execution::ExecutionMode::Chunked
        {
            let ctx = crate::execution::ExecutionContext::new(
                crate::execution::ExecutionOptions {
                    mode: crate::execution::ExecutionMode::Chunked,
                    ..Default::default()
                },
                Default::default(),
            )?;
            let fingerprint = crate::execution::SourceFingerprint::read(dataset_path)?;
            let report = QualityEngine::verify_lazy(
                crate::execution::source::prepare(dataset_path, &ctx)?,
                &Contract::from_file(rules_path)?,
                &ctx,
            )?;
            fingerprint.verify()?;
            return Ok(ValidationResult {
                failed: strict && !report.all_passed,
                report,
                strict,
            });
        }
        let frame = load_data(dataset_path, None)?;
        let contract = Contract::from_file(rules_path)?;
        let report = QualityEngine::verify_contract(&frame, &contract)?;
        Ok(ValidationResult {
            failed: strict && !report.all_passed,
            report,
            strict,
        })
    }

    pub fn load_pipeline(&self, path: &Path) -> Result<PipelineConfig> {
        let content = fs::read_to_string(path)
            .map_err(|e| anyhow!("Failed to read pipeline {}: {e}", path.display()))?;
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let mut config: PipelineConfig = if ext.eq_ignore_ascii_case("json") {
            serde_json::from_str(&content)?
        } else if ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml") {
            serde_yaml::from_str(&content)?
        } else {
            bail!("Unsupported pipeline extension '.{ext}'; use .json, .yaml, or .yml")
        };
        let base = path.parent().unwrap_or_else(|| Path::new("."));
        for source in &mut config.sources {
            if source.path.is_relative() {
                source.path = base.join(&source.path);
            }
        }
        if config.sink.path.is_relative() {
            config.sink.path = base.join(&config.sink.path);
        }
        if let Some(gate) = &mut config.quality
            && gate.contract.is_relative()
        {
            gate.contract = base.join(&gate.contract);
        }
        config.resolve_output_paths(base);
        Ok(config)
    }

    pub fn run_pipeline(&self, path: &Path) -> Result<DatasetSummary> {
        let config = self.load_pipeline(path)?;
        self.run_pipeline_config(config)
    }

    pub fn run_pipeline_config(&self, config: PipelineConfig) -> Result<DatasetSummary> {
        self.run_pipeline_config_with_cancel(config, || false)
    }

    pub fn run_pipeline_config_with_cancel(
        &self,
        config: PipelineConfig,
        cancelled: impl Fn() -> bool,
    ) -> Result<DatasetSummary> {
        require_legacy_memory(
            &config
                .sources
                .iter()
                .map(|s| s.path.clone())
                .collect::<Vec<_>>(),
        )?;
        let frame = PipelineEngine::execute_with_cancel(&config, &cancelled)?;
        check_cancelled(&cancelled)?;
        let id = self.new_id();
        let summary = summarize_frame(
            &id,
            config.effective_outputs()[0]
                .sink
                .path
                .display()
                .to_string(),
            &frame,
            DEFAULT_PREVIEW_SIZE,
        )?;
        PipelineEngine::publish_result(&config, &frame, &cancelled)?;
        self.frames
            .lock()
            .map_err(|_| anyhow!("Dataset store is unavailable"))?
            .insert(id, frame);
        Ok(summary)
    }

    pub fn convert(&self, request: &ConvertRequest) -> Result<usize> {
        let workflow = v2::WorkflowRequestV2 {
            options: Default::default(),
            workflow: v2::WorkflowV2::Conversion {
                request: request.clone(),
            },
        };
        if self.inspect_workflow(&workflow)?.resolved_mode
            == crate::execution::ExecutionMode::Chunked
        {
            let response = self.run_workflow_v2(workflow, Default::default())?;
            if response.failed {
                bail!(
                    "{}",
                    response
                        .run
                        .error
                        .map(|e| e.message)
                        .unwrap_or_else(|| "Conversion failed".into())
                );
            }
            if let Some(v2::WorkflowPayloadV2::Conversion {
                files_converted, ..
            }) = response.result
            {
                return Ok(files_converted);
            }
            bail!("Conversion result missing");
        }
        self.convert_with_cancel(request, || false)
    }

    pub fn convert_with_cancel(
        &self,
        request: &ConvertRequest,
        cancelled: impl Fn() -> bool,
    ) -> Result<usize> {
        if request.input.is_dir() {
            crate::execution::storage::reject_directory_overlap(&request.input, &request.output)?;
        }
        let mut paths = Vec::new();
        if request.input.is_dir() {
            collect_supported_files(&request.input, &mut paths)?;
        } else {
            paths.push(request.input.clone());
        }
        require_legacy_memory(&paths)?;
        if !request.partition_by.is_empty() {
            crate::execution::storage::reject_output_containing_sources(&request.output, &paths)?;
        }
        let target = match request.target.to_ascii_lowercase().as_str() {
            "parquet" => "parquet",
            "ipc" | "arrow" => "arrow",
            "csv" => "csv",
            other => bail!("Unsupported target format '{other}'; use parquet, ipc, or csv"),
        };
        if !request.partition_by.is_empty() && target != "parquet" {
            bail!("Partitioning is only supported for Parquet output");
        }
        let fingerprints = paths
            .iter()
            .map(|p| crate::execution::SourceFingerprint::read(p))
            .collect::<Result<Vec<_>>>()?;
        let publication = if request.input.is_dir() || !request.partition_by.is_empty() {
            crate::execution::storage::Publication::directory(&request.output)?
        } else {
            crate::execution::storage::Publication::new(&request.output)?
        };
        let ctx = crate::execution::ExecutionContext::new(Default::default(), Default::default())?;
        if request.input.is_file() {
            check_cancelled(&cancelled)?;
            convert_file(
                &request.input,
                &publication.staging,
                target,
                &request.compression,
                &request.partition_by,
            )?;
            for source in &fingerprints {
                source.verify()?;
            }
            check_cancelled(&cancelled)?;
            publication.publish(&ctx)?;
            return Ok(1);
        }
        if !request.input.is_dir() {
            bail!(
                "Input '{}' does not exist or is not a file/directory",
                request.input.display()
            );
        }
        let mut files = Vec::new();
        collect_supported_files(&request.input, &mut files)?;
        if files.is_empty() {
            bail!(
                "No supported input files found under '{}'",
                request.input.display()
            );
        }
        let mut destinations = std::collections::HashSet::new();
        fs::create_dir_all(&publication.staging)?;
        for file in &files {
            check_cancelled(&cancelled)?;
            let relative = file.strip_prefix(&request.input)?;
            let mut destination = publication.staging.join(relative);
            destination.set_extension(target);
            if !destinations.insert(destination.clone()) {
                bail!("Multiple inputs map to the same conversion output");
            }
            if request.partition_by.is_empty() {
                convert_file(file, &destination, target, &request.compression, &[])?;
            } else {
                convert_file(
                    file,
                    &destination.with_extension(""),
                    target,
                    &request.compression,
                    &request.partition_by,
                )?;
            }
        }
        for source in &fingerprints {
            source.verify()?;
        }
        check_cancelled(&cancelled)?;
        publication.publish(&ctx)?;
        Ok(files.len())
    }
}

pub(crate) fn summarize_frame(
    id: &str,
    path: String,
    frame: &DataFrame,
    preview_size: usize,
) -> Result<DatasetSummary> {
    let rows = frame.height();
    let columns = frame
        .columns()
        .iter()
        .map(|column| {
            let numeric = compute_numeric_stats(column);
            let categorical = compute_categorical_stats(column);
            ColumnProfile {
                name: column.name().to_string(),
                data_type: format!("{:?}", column.dtype()),
                null_count: column.null_count(),
                null_percent: if rows == 0 {
                    0.0
                } else {
                    column.null_count() as f64 * 100.0 / rows as f64
                },
                non_finite_count: if is_numeric_dtype(column.dtype()) {
                    column.len()
                        - column.null_count()
                        - crate::eda::stats::extract_numeric_values(column).len()
                } else {
                    0
                },
                unique_count: categorical.as_ref().map(|stats| stats.unique),
                mean: numeric
                    .as_ref()
                    .map(|stats| stats.mean)
                    .filter(|v| v.is_finite()),
                std: numeric
                    .as_ref()
                    .map(|stats| stats.std)
                    .filter(|v| v.is_finite()),
                min: numeric
                    .as_ref()
                    .map(|stats| stats.min)
                    .filter(|v| v.is_finite()),
                q25: numeric
                    .as_ref()
                    .map(|stats| stats.q25)
                    .filter(|v| v.is_finite()),
                median: numeric
                    .as_ref()
                    .map(|stats| stats.median)
                    .filter(|v| v.is_finite()),
                q75: numeric
                    .as_ref()
                    .map(|stats| stats.q75)
                    .filter(|v| v.is_finite()),
                max: numeric
                    .as_ref()
                    .map(|stats| stats.max)
                    .filter(|v| v.is_finite()),
                skewness: numeric
                    .as_ref()
                    .map(|stats| stats.skewness)
                    .filter(|v| v.is_finite()),
                kurtosis: numeric
                    .as_ref()
                    .map(|stats| stats.kurtosis)
                    .filter(|v| v.is_finite()),
                count: numeric
                    .as_ref()
                    .map(|stats| stats.count)
                    .or_else(|| categorical.as_ref().map(|stats| stats.count)),
                top_value: categorical.as_ref().map(|stats| stats.top.clone()),
                top_frequency: categorical.as_ref().map(|stats| stats.freq),
                value_counts: top_value_counts(column, 10),
                histogram: numeric
                    .as_ref()
                    .map(|stats| histogram_profile(column, stats.min, stats.max)),
            }
        })
        .collect();
    let duplicate_rows = rows.saturating_sub(
        frame
            .unique::<Vec<String>, String>(None, UniqueKeepStrategy::First, None)?
            .height(),
    );
    let matrix_columns = frame.columns().iter().take(50).collect::<Vec<_>>();
    let null_masks = matrix_columns
        .iter()
        .map(|column| column.is_null())
        .collect::<Vec<_>>();
    let sample_count = rows.min(100);
    let sampled_rows = (0..sample_count)
        .map(|sample| {
            let row = if sample_count == 0 {
                0
            } else {
                sample * rows / sample_count
            };
            null_masks
                .iter()
                .map(|mask| mask.get(row).unwrap_or(false))
                .collect()
        })
        .collect();
    let total_missing_cells = frame
        .columns()
        .iter()
        .map(|column| column.null_count())
        .sum();
    Ok(DatasetSummary {
        dataset_id: id.to_owned(),
        path,
        row_count: rows,
        column_count: frame.width(),
        duplicate_rows,
        columns,
        missingness: MissingnessProfile {
            columns: matrix_columns
                .iter()
                .map(|column| column.name().to_string())
                .collect(),
            sampled_rows,
            total_missing_cells,
        },
        correlation: {
            let numeric_columns = frame
                .columns()
                .iter()
                .filter(|column| is_numeric_dtype(column.dtype()))
                .take(32)
                .cloned()
                .collect::<Vec<_>>();
            if numeric_columns.len() >= 2 {
                DataFrame::new(frame.height(), numeric_columns)
                    .ok()
                    .and_then(|numeric| compute_correlation_details(&numeric))
                    .map(|r| CorrelationProfile {
                        columns: r.columns,
                        values: r.values,
                        defined: r.defined,
                        pair_counts: r.pair_counts,
                    })
            } else {
                None
            }
        },
        pairplot: {
            let numeric_columns = frame
                .columns()
                .iter()
                .filter(|column| is_numeric_dtype(column.dtype()))
                .take(32)
                .collect::<Vec<_>>();
            if numeric_columns.len() < 2 || rows == 0 {
                None
            } else {
                let casted = numeric_columns
                    .iter()
                    .map(|column| column.cast(&DataType::Float64))
                    .collect::<PolarsResult<Vec<_>>>()?;
                let samples = rows.min(300);
                let values = (0..samples)
                    .map(|sample| {
                        let row = sample * rows / samples;
                        casted
                            .iter()
                            .map(|column| {
                                column
                                    .f64()
                                    .ok()
                                    .and_then(|series| series.get(row).filter(|v| v.is_finite()))
                            })
                            .collect()
                    })
                    .collect();
                Some(ScatterMatrixProfile {
                    columns: numeric_columns
                        .iter()
                        .map(|column| column.name().to_string())
                        .collect(),
                    values,
                })
            }
        },
        preview: frame_preview(id, frame, 0, preview_size)?,
    })
}

fn top_value_counts(column: &Column, limit: usize) -> Vec<ValueFrequency> {
    let series = column.as_materialized_series();
    let mut counts = HashMap::<String, usize>::new();
    for index in 0..series.len() {
        if let Ok(value) = series.get(index) {
            if value.is_null() {
                continue;
            }
            *counts.entry(value.to_string()).or_default() += 1;
        }
    }
    let mut values = counts
        .into_iter()
        .map(|(value, count)| ValueFrequency { value, count })
        .collect::<Vec<_>>();
    values.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.value.cmp(&b.value)));
    values.truncate(limit);
    values
}

fn histogram_profile(column: &Column, min: f64, max: f64) -> HistogramProfile {
    let values = crate::eda::stats::extract_numeric_values(column);
    let bins = 24usize;
    let mut counts = vec![0; bins];
    if (max - min).abs() <= f64::EPSILON {
        counts[0] = values.len();
        return HistogramProfile {
            edges: vec![min, max],
            counts: vec![values.len()],
        };
    }
    let width = (max - min) / bins as f64;
    for value in values {
        let index = (((value - min) / width).floor() as usize).min(bins - 1);
        counts[index] += 1;
    }
    let edges = (0..=bins).map(|index| min + width * index as f64).collect();
    HistogramProfile { edges, counts }
}

fn frame_preview(id: &str, frame: &DataFrame, offset: usize, limit: usize) -> Result<DataPreview> {
    let total = frame.height();
    let start = offset.min(total);
    let count = limit
        .clamp(1, MAX_PREVIEW_SIZE)
        .min(total.saturating_sub(start));
    let slice = frame.slice(start as i64, count);
    let mut rows = Vec::with_capacity(slice.height());
    for index in 0..slice.height() {
        let row = slice.get_row(index)?;
        rows.push(
            row.0
                .iter()
                .take(MAX_PREVIEW_COLUMNS)
                .map(|value| {
                    let text = value.to_string();
                    let mut chars = text.chars();
                    let bounded = chars
                        .by_ref()
                        .take(MAX_PREVIEW_CELL_CHARS)
                        .collect::<String>();
                    if chars.next().is_some() {
                        format!("{bounded}…")
                    } else {
                        bounded
                    }
                })
                .collect(),
        );
    }
    Ok(DataPreview {
        dataset_id: id.to_owned(),
        row_count: rows.len(),
        column_names: frame
            .get_column_names()
            .iter()
            .take(MAX_PREVIEW_COLUMNS)
            .map(|name| name.to_string())
            .collect(),
        rows,
        offset: start,
        total_rows: total,
        total_columns: frame.width(),
    })
}

fn write_by_extension(frame: &mut DataFrame, output: &Path) -> Result<()> {
    let ext = output
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "parquet" => SinkEngine::write_parquet(frame, output),
        "ipc" | "arrow" => SinkEngine::write_ipc(frame, output),
        "csv" => SinkEngine::write_csv(frame, output),
        _ => bail!(
            "Unsupported output format for '{}'; use .csv, .parquet, .ipc, or .arrow",
            output.display()
        ),
    }
}

fn convert_file(
    input: &Path,
    output: &Path,
    target: &str,
    compression: &str,
    partitions: &[String],
) -> Result<()> {
    let mut frame = load_data(input, None)?;
    if !partitions.is_empty() {
        SinkEngine::write_partitioned_parquet(&frame, output, partitions, compression)?;
    } else {
        match target {
            "parquet" => {
                SinkEngine::write_parquet_with_compression(&mut frame, output, compression)?
            }
            "arrow" => SinkEngine::write_ipc(&mut frame, output)?,
            "csv" => SinkEngine::write_csv(&mut frame, output)?,
            _ => unreachable!(),
        }
    }
    Ok(())
}

fn collect_supported_files(dir: &Path, files: &mut Vec<PathBuf>) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_type()?.is_symlink() {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_supported_files(&path, files)?;
        } else if path.is_file() && FileFormat::detect(&path).is_some() {
            files.push(path);
        }
    }
    files.sort();
    Ok(())
}

fn require_legacy_memory(paths: &[PathBuf]) -> Result<()> {
    if crate::execution::inspect(paths, &Default::default())?.resolved_mode
        == crate::execution::ExecutionMode::Chunked
    {
        bail!(crate::execution::ExecutionError::Unsupported(
            "This legacy materialized-result API requires workflow v2 for sources above 1 GB"
                .into()
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_dir(label: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "cassandra_app_{label}_{}_{}",
            std::process::id(),
            nonce
        ))
    }

    #[test]
    fn dataset_previews_are_bounded_and_paged() -> Result<()> {
        let root = test_dir("preview");
        fs::create_dir_all(&root)?;
        let source = root.join("rows.csv");
        let content = format!(
            "id,value\n{}",
            (0..150)
                .map(|n| format!("{n},{n}"))
                .collect::<Vec<_>>()
                .join("\n")
        );
        fs::write(&source, content)?;
        let app = CassandraApp::default();
        let summary = app.open_dataset(&source, None)?;
        assert_eq!(summary.preview.row_count, 100);
        assert_eq!(summary.preview.total_rows, 150);
        let second_page = app.preview(&summary.dataset_id, 100, 100)?;
        assert_eq!(second_page.offset, 100);
        assert_eq!(second_page.row_count, 50);
        assert!(app.preview(&summary.dataset_id, 0, 10_000)?.row_count <= MAX_PREVIEW_SIZE);
        app.close_dataset(&summary.dataset_id)?;
        assert!(app.preview(&summary.dataset_id, 0, 10).is_err());
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn previews_bound_wide_columns_and_long_cells() -> Result<()> {
        let root = test_dir("wide_preview");
        fs::create_dir_all(&root)?;
        let source = root.join("wide.csv");
        let headers = (0..150)
            .map(|index| format!("column_{index}"))
            .collect::<Vec<_>>()
            .join(",");
        let values = (0..150)
            .map(|_| "x".repeat(400))
            .collect::<Vec<_>>()
            .join(",");
        fs::write(&source, format!("{headers}\n{values}\n"))?;
        let summary = CassandraApp::default().open_dataset(&source, None)?;
        assert_eq!(summary.preview.total_columns, 150);
        assert_eq!(summary.preview.column_names.len(), MAX_PREVIEW_COLUMNS);
        assert!(summary.preview.rows[0][0].chars().count() <= MAX_PREVIEW_CELL_CHARS + 1);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn directory_conversion_preserves_relative_paths() -> Result<()> {
        let root = test_dir("convert");
        let input = root.join("input");
        let output = root.join("output");
        fs::create_dir_all(input.join("nested"))?;
        fs::write(input.join("first.csv"), "id,value\n1,a\n")?;
        fs::write(input.join("nested/second.csv"), "id,value\n2,b\n")?;
        let converted = CassandraApp::default().convert(&ConvertRequest {
            input,
            output: output.clone(),
            target: "parquet".to_owned(),
            compression: "zstd".to_owned(),
            partition_by: Vec::new(),
        })?;
        assert_eq!(converted, 2);
        assert!(output.join("first.parquet").is_file());
        assert!(output.join("nested/second.parquet").is_file());
        fs::remove_dir_all(root)?;
        Ok(())
    }
}

#[cfg(test)]
mod workbench_tests;
