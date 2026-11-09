//! Additive backend contracts. No frontend dependency or GUI consumption.
use super::*;
use crate::engine::pipeline::{QualityGateMode, chunked};
use crate::execution::{
    self, ExecutionContext, ExecutionError, ExecutionOptions, ExecutionPlan, RuntimeLimits,
    profile::{self, DatasetProfileV2},
    source,
    storage::{self, Publication, Workspace},
};
use anyhow::Context;
mod pipeline_outputs;
pub use pipeline_outputs::PipelineOutputResult;
use std::{
    sync::atomic::AtomicBool,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Clone)]
pub(super) struct DiskSession {
    pub(super) path: PathBuf,
    pub(super) sample_path: Option<PathBuf>,
    workspace: Arc<Workspace>,
    pub(super) rows: usize,
    columns: usize,
}
impl DiskSession {
    pub(super) fn preview(&self, id: &str, offset: usize, limit: usize) -> Result<DataPreview> {
        let _owner = &self.workspace;
        let frame = if offset >= self.rows {
            DataFrame::empty_with_schema(
                crate::core::loader::scan_file(&self.path, None)?
                    .collect_schema()?
                    .as_ref(),
            )
        } else {
            let mut plan = crate::core::loader::scan_file(&self.path, None)?;
            let schema = plan.collect_schema()?;
            plan.select(
                schema
                    .iter_names()
                    .take(MAX_PREVIEW_COLUMNS)
                    .map(|n| col(n.as_str()))
                    .collect::<Vec<_>>(),
            )
            .slice(
                i64::try_from(offset)?,
                limit.clamp(1, MAX_PREVIEW_SIZE) as IdxSize,
            )
            .collect_with_engine(Engine::Streaming)?
            .unwrap_single()
        };
        let mut preview = frame_preview(id, &frame, 0, limit)?;
        preview.offset = offset;
        preview.total_rows = self.rows;
        preview.total_columns = self.columns;
        Ok(preview)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WorkflowV2 {
    OpenDataset {
        path: PathBuf,
    },
    Eda {
        path: PathBuf,
        report_path: Option<PathBuf>,
        interactive_report_path: Option<PathBuf>,
        plots_directory: Option<PathBuf>,
    },
    Query {
        request: QueryRequest,
    },
    Validation {
        dataset_path: PathBuf,
        rules_path: PathBuf,
        strict: bool,
    },
    Pipeline {
        config: PipelineConfig,
    },
    Conversion {
        request: ConvertRequest,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowRequestV2 {
    #[serde(default)]
    pub options: ExecutionOptions,
    #[serde(flatten)]
    pub workflow: WorkflowV2,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WorkflowPayloadV2 {
    Profile {
        profile: Box<DatasetProfileV2>,
    },
    Query {
        preview: DataPreview,
        output_path: Option<String>,
    },
    Validation {
        validation: ValidationResult,
    },
    Pipeline {
        profile: Box<DatasetProfileV2>,
        output_path: String,
        quality: Option<QualityReport>,
        #[serde(default)]
        outputs: Vec<PipelineOutputResult>,
    },
    Conversion {
        files_converted: usize,
        output_path: String,
        rows_written: u64,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunStage {
    pub name: String,
    pub duration_ms: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunError {
    pub code: String,
    pub message: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunReport {
    pub schema_version: u32,
    pub run_id: String,
    pub workflow: String,
    pub cassandra_version: String,
    pub polars_version: String,
    pub started_unix_ms: u128,
    pub duration_ms: u64,
    pub status: String,
    pub options: ExecutionOptions,
    pub configuration: WorkflowV2,
    pub plan: ExecutionPlan,
    pub outputs: Vec<String>,
    pub rows_written: Option<u64>,
    pub stages: Vec<RunStage>,
    pub warnings: Vec<String>,
    pub error: Option<RunError>,
    pub quality: Option<QualityReport>,
    pub peak_workspace_bytes: u64,
    pub external_sort_runs: u64,
    pub external_sort_bytes: u64,
    pub sampling: Option<crate::execution::profile::Sampling>,
    pub result_rows: Option<u64>,
    pub result_schema: Vec<(String, String)>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowResponseV2 {
    pub schema_version: u32,
    pub run_id: String,
    pub failed: bool,
    pub result: Option<WorkflowPayloadV2>,
    pub run: RunReport,
}
#[derive(Debug, Serialize)]
pub struct BackendCapabilities {
    pub schema_version: u32,
    pub large_file_bytes: u64,
    pub default_batch_rows: usize,
    pub modes: Vec<&'static str>,
    pub incremental_formats: Vec<&'static str>,
    pub limits: RuntimeLimits,
    pub cancellation: &'static str,
}

impl CassandraApp {
    pub fn backend_capabilities(&self) -> Result<BackendCapabilities> {
        Ok(BackendCapabilities {
            schema_version: 2,
            large_file_bytes: execution::LARGE_FILE_BYTES,
            default_batch_rows: execution::DEFAULT_BATCH_ROWS,
            modes: vec!["auto", "in_memory", "chunked"],
            incremental_formats: vec![
                "csv", "tsv", "ndjson", "parquet", "ipc", "json", "xlsx", "xlsm", "xlsb",
            ],
            limits: RuntimeLimits::configured()?,
            cancellation: "between batches and phases; active engine calls may finish",
        })
    }
    pub fn get_run_report(&self, id: &str) -> Result<RunReport> {
        self.run_reports
            .lock()
            .map_err(|_| anyhow!("Run report store unavailable"))?
            .iter()
            .find(|r| r.run_id == id)
            .cloned()
            .context("Run report not found")
    }
    pub fn inspect_workflow(&self, request: &WorkflowRequestV2) -> Result<ExecutionPlan> {
        let paths = workflow_paths_with_options(&request.workflow, &request.options)?
            .into_iter()
            .map(|p| {
                request
                    .options
                    .source_snapshots
                    .get(&p)
                    .cloned()
                    .unwrap_or(p)
            })
            .collect::<Vec<_>>();
        if let WorkflowV2::Conversion { request } = &request.workflow {
            if request.input.is_dir() {
                storage::reject_directory_overlap(&request.input, &request.output)?;
            } else if !request.partition_by.is_empty() {
                storage::reject_output_containing_sources(&request.output, &paths)?;
            }
        }
        if let WorkflowV2::Eda {
            plots_directory: Some(output),
            ..
        } = &request.workflow
        {
            storage::reject_output_containing_sources(output, &paths)?;
        }
        if let WorkflowV2::Pipeline { config } = &request.workflow {
            config.validate_outputs()?;
            for output in config.effective_outputs() {
                if !output.sink.partition_by.is_empty() {
                    let destination = storage::canonical_target(&output.sink.path)?;
                    for path in &paths {
                        if storage::canonical_target(path)?.starts_with(&destination) {
                            bail!(ExecutionError::InvalidOptions(
                                "Partitioned sink must not contain an input source".into()
                            ));
                        }
                    }
                }
            }
        }
        let mut plan = execution::inspect(&paths, &request.options)?;
        // All v2 results use snapshots, even when source loading is eager.
        plan.uses_temporary_files = true;
        if let WorkflowV2::Pipeline { config } = &request.workflow {
            plan.global_operations =
                config
                    .joins
                    .iter()
                    .map(|_| "join".to_owned())
                    .chain(
                        config
                            .transformations
                            .iter()
                            .chain(
                                config
                                    .outputs
                                    .iter()
                                    .flat_map(|output| &output.transformations),
                            )
                            .filter_map(|op| match op {
                                crate::engine::pipeline::PipelineOp::Winsorize { .. } => {
                                    Some("winsorize".into())
                                }
                                crate::engine::pipeline::PipelineOp::DropDuplicates { .. } => {
                                    Some("deduplicate".into())
                                }
                                crate::engine::pipeline::PipelineOp::Impute {
                                    strategy, ..
                                } if strategy != "constant" => Some(format!("impute_{strategy}")),
                                _ => None,
                            }),
                    )
                    .collect();
            plan.additional_passes = plan.global_operations.len() * 2;
        }
        if matches!(
            request.workflow,
            WorkflowV2::OpenDataset { .. } | WorkflowV2::Eda { .. }
        ) {
            plan.additional_passes += 2;
        }
        plan.warnings.push("Memory and temporary budgets are operational limits, not OS isolation. Fingerprints use size and mtime, not content hashes.".into());
        Ok(plan)
    }
    pub fn run_workflow_v2(
        &self,
        request: WorkflowRequestV2,
        cancel: Arc<AtomicBool>,
    ) -> Result<WorkflowResponseV2> {
        let started = Instant::now();
        let plan = self.inspect_workflow(&request)?;
        let mut effective = request.options.clone();
        effective.mode = plan.resolved_mode;
        let ctx = ExecutionContext::new(effective, cancel)?;
        let run_id = execution::unique_id();
        let mut run = RunReport {
            schema_version: 1,
            run_id: run_id.clone(),
            workflow: workflow_name(&request.workflow).into(),
            cassandra_version: env!("CARGO_PKG_VERSION").into(),
            polars_version: "0.55.2".into(),
            started_unix_ms: SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis(),
            duration_ms: 0,
            status: "running".into(),
            options: request.options,
            configuration: request.workflow.clone(),
            plan,
            outputs: vec![],
            rows_written: None,
            stages: vec![],
            warnings: vec![],
            error: None,
            quality: None,
            peak_workspace_bytes: 0,
            external_sort_runs: 0,
            external_sort_bytes: 0,
            sampling: None,
            result_rows: None,
            result_schema: vec![],
        };
        let mut created_sessions = vec![];
        let outcome = self.execute_v2(request.workflow, &ctx, &mut run, &mut created_sessions);
        let mut result = None;
        let failed;
        match outcome {
            Ok(payload) => {
                match &payload {
                    WorkflowPayloadV2::Profile { profile }
                    | WorkflowPayloadV2::Pipeline { profile, .. } => {
                        run.sampling = Some(profile.sampling.clone());
                        run.result_rows = Some(profile.row_count);
                        run.result_schema = profile
                            .exact_columns
                            .iter()
                            .map(|c| (c.name.clone(), c.data_type.clone()))
                            .collect();
                    }
                    WorkflowPayloadV2::Query { preview, .. } => {
                        run.result_rows = Some(preview.total_rows as u64);
                    }
                    _ => {}
                }
                failed = matches!(&payload,WorkflowPayloadV2::Validation{validation} if validation.failed)
                    || matches!(&payload,WorkflowPayloadV2::Pipeline{quality:Some(q),..} if !q.all_passed&&run.status=="failed");
                result = Some(payload);
                if run.status == "running" {
                    run.status = if failed { "failed" } else { "succeeded" }.into();
                }
            }
            Err(error) => {
                failed = true;
                run.status = if error
                    .downcast_ref::<ExecutionError>()
                    .is_some_and(|e| matches!(e, ExecutionError::Cancelled))
                {
                    "cancelled"
                } else {
                    "failed"
                }
                .into();
                run.error = Some(RunError {
                    code: error
                        .downcast_ref::<ExecutionError>()
                        .map(ExecutionError::code)
                        .unwrap_or("operation_failed")
                        .into(),
                    message: format!("{error:#}"),
                });
                for id in created_sessions {
                    let _ = self.close_dataset(&id);
                }
            }
        }
        run.duration_ms = started.elapsed().as_millis() as u64;
        run.stages.push(RunStage {
            name: "workflow_total".into(),
            duration_ms: run.duration_ms,
        });
        run.peak_workspace_bytes = ctx.workspace.peak_bytes.load(Ordering::Relaxed);
        run.external_sort_runs = ctx.workspace.external_runs.load(Ordering::Relaxed);
        run.external_sort_bytes = ctx.workspace.external_sort_bytes.load(Ordering::Relaxed);
        let retained = self
            .disk_frames
            .lock()
            .map_err(|_| anyhow!("Dataset store unavailable"))?
            .values()
            .filter(|session| Arc::ptr_eq(&session.workspace, &ctx.workspace))
            .flat_map(|session| {
                std::iter::once(session.path.clone()).chain(session.sample_path.clone())
            })
            .collect::<Vec<_>>();
        if let Err(error) = ctx.workspace.cleanup_except(&retained) {
            run.warnings
                .push(format!("Temporary cleanup incomplete: {error}"));
        }
        let mut reports = self
            .run_reports
            .lock()
            .map_err(|_| anyhow!("Run report store unavailable"))?;
        reports.push(run.clone());
        if reports.len() > 100 {
            reports.remove(0);
        }
        Ok(WorkflowResponseV2 {
            schema_version: 2,
            run_id,
            failed,
            result,
            run,
        })
    }
    pub(super) fn freeze_and_profile(
        &self,
        plan: LazyFrame,
        label: &str,
        ctx: &ExecutionContext,
        created: &mut Vec<String>,
    ) -> Result<DatasetProfileV2> {
        let path = ctx.workspace.file("parquet");
        let rows = storage::parquet(plan, &path, "zstd", ctx)?;
        let snapshot = crate::core::loader::scan_file(&path, None)?;
        let mut inspect = snapshot.clone();
        let width = inspect.collect_schema()?.len();
        let id = self.new_id();
        let mut session = DiskSession {
            path,
            sample_path: None,
            workspace: ctx.workspace.clone(),
            rows: usize::try_from(rows)?,
            columns: width,
        };
        let preview = session.preview(&id, 0, 100)?;
        let (profile, mut sample) =
            profile::profile_with_sample(snapshot, &id, label, preview, ctx)?;
        let sample_path = ctx.workspace.file("parquet");
        SinkEngine::write_parquet(&mut sample, &sample_path)?;
        session.sample_path = Some(sample_path);
        ctx.check()?;
        self.disk_frames
            .lock()
            .map_err(|_| anyhow!("Dataset store unavailable"))?
            .insert(id.clone(), session);
        created.push(id);
        Ok(profile)
    }
    fn execute_v2(
        &self,
        workflow: WorkflowV2,
        ctx: &ExecutionContext,
        run: &mut RunReport,
        created: &mut Vec<String>,
    ) -> Result<WorkflowPayloadV2> {
        ctx.check()?;
        match workflow {
            WorkflowV2::OpenDataset { path } => {
                let plan = source::prepare(&path, ctx)?;
                let start = Instant::now();
                let profile =
                    self.freeze_and_profile(plan, &path.display().to_string(), ctx, created)?;
                verify_sources(run)?;
                run.stages.push(RunStage {
                    name: "snapshot_and_profile".into(),
                    duration_ms: start.elapsed().as_millis() as u64,
                });
                Ok(WorkflowPayloadV2::Profile {
                    profile: Box::new(profile),
                })
            }
            WorkflowV2::Eda {
                path,
                report_path,
                interactive_report_path,
                plots_directory,
            } => {
                let profile = self.freeze_and_profile(
                    source::prepare(&path, ctx)?,
                    &path.display().to_string(),
                    ctx,
                    created,
                )?;
                verify_sources(run)?;
                // Reports must identify their sample scope; the JSON profile carries full counts.
                let sample_path = self
                    .disk_frames
                    .lock()
                    .map_err(|_| anyhow!("Dataset store unavailable"))?
                    .get(&profile.dataset_id)
                    .and_then(|s| s.sample_path.clone())
                    .context("Sample missing")?;
                let sample = crate::core::loader::load_data(&sample_path, None)?;
                for (output, interactive) in [(report_path, false), (interactive_report_path, true)]
                {
                    if let Some(output) = output {
                        let publication = Publication::new(&output)?;
                        if interactive {
                            crate::eda::interactive::generate_interactive_report(
                                &sample,
                                &publication.staging,
                            )?;
                        } else {
                            crate::eda::report::generate_automated_report(
                                &sample,
                                &publication.staging,
                            )?;
                        }
                        let html = fs::read_to_string(&publication.staging)?;
                        let note = format!(
                            "<aside><strong>Sample statistics:</strong> {} of {} rows; seed 42. Full exact counts are in the v2 JSON profile.</aside>",
                            profile.sampling.sampled_rows, profile.row_count
                        );
                        fs::write(
                            &publication.staging,
                            html.replacen("<body>", &format!("<body>{note}"), 1),
                        )?;
                        ctx.check()?;
                        publication.publish(ctx)?;
                        run.outputs.push(output.display().to_string());
                    }
                }
                if let Some(output) = plots_directory {
                    let publication = Publication::directory(&output)?;
                    fs::create_dir_all(&publication.staging)?;
                    crate::eda::plots::correlation_and_heatmap(
                        &sample,
                        Some(&publication.staging),
                    )?;
                    ctx.check()?;
                    crate::eda::plots::additional_visualizations(
                        &sample,
                        Some(&publication.staging),
                    )?;
                    publication.publish(ctx)?;
                    run.outputs.push(output.display().to_string());
                }
                Ok(WorkflowPayloadV2::Profile {
                    profile: Box::new(profile),
                })
            }
            WorkflowV2::Query { request } => {
                let mut sql = SqlEngine::new();
                for input in request.tables {
                    if input.name.trim().is_empty() {
                        bail!("SQL table name cannot be empty");
                    }
                    sql.register_lazy(
                        &input.name,
                        source::prepare_with_options(
                            &input.path,
                            ctx,
                            input.read_options.as_ref().or_else(|| {
                                ctx.options
                                    .source_options
                                    .get(&input.path)
                                    .or_else(|| ctx.options.source_options.get(Path::new("*")))
                            }),
                        )?,
                    );
                }
                let plan = sql.plan_with_loader(&request.query, |p| source::prepare(p, ctx))?;
                if ctx.options.mode == execution::ExecutionMode::Chunked {
                    crate::execution::preflight::validate_sql_plan(&plan)?;
                }
                let path = ctx.workspace.file("parquet");
                let rows = storage::parquet(plan, &path, "zstd", ctx)?;
                verify_sources(run)?;
                let snapshot = crate::core::loader::scan_file(&path, None)?;
                let mut inspect = snapshot.clone();
                let schema = inspect.collect_schema()?;
                let width = schema.len();
                run.result_schema = schema
                    .iter()
                    .map(|(name, dtype)| (name.to_string(), format!("{dtype:?}")))
                    .collect();
                if let Some(output) = &request.output_path {
                    let target = target_for_path(output)?;
                    let publication = Publication::new(output)?;
                    storage::export(snapshot, &publication.staging, target, "snappy", &[], ctx)?;
                    publication.publish(ctx)?;
                    run.outputs.push(output.display().to_string());
                    run.rows_written = Some(rows);
                }
                let id = self.new_id();
                let session = DiskSession {
                    path,
                    sample_path: None,
                    workspace: ctx.workspace.clone(),
                    rows: usize::try_from(rows)?,
                    columns: width,
                };
                let preview = session.preview(&id, 0, 100)?;
                ctx.check()?;
                self.disk_frames
                    .lock()
                    .map_err(|_| anyhow!("Dataset store unavailable"))?
                    .insert(id.clone(), session);
                created.push(id);
                Ok(WorkflowPayloadV2::Query {
                    preview,
                    output_path: request.output_path.map(|p| p.display().to_string()),
                })
            }
            WorkflowV2::Validation {
                dataset_path,
                rules_path,
                strict,
            } => {
                let contract = match ctx.options.contracts.get(&rules_path) {
                    Some(contract) => contract.clone(),
                    None => Contract::from_file(&rules_path)?,
                };
                let report = QualityEngine::verify_lazy_with_examples(
                    source::prepare(&dataset_path, ctx)?,
                    &contract,
                    ctx,
                    ctx.options.include_examples,
                )?;
                verify_sources(run)?;
                run.quality = Some(report.clone());
                Ok(WorkflowPayloadV2::Validation {
                    validation: ValidationResult {
                        failed: strict && !report.all_passed,
                        report,
                        strict,
                    },
                })
            }
            WorkflowV2::Pipeline { config } => {
                pipeline_outputs::execute(self, &config, ctx, run, created)
            }
            WorkflowV2::Conversion { request } => {
                let files = workflow_paths_with_options(
                    &WorkflowV2::Conversion {
                        request: request.clone(),
                    },
                    &ctx.options,
                )?;
                let directory = request.input.is_dir()
                    || (!ctx.options.source_snapshots.is_empty()
                        && !ctx.options.source_snapshots.contains_key(&request.input));
                if files.is_empty() {
                    bail!("No supported input files found");
                }
                let target = match request.target.to_ascii_lowercase().as_str() {
                    "parquet" => "parquet",
                    "ipc" | "arrow" => "arrow",
                    "csv" => "csv",
                    _ => bail!("Unsupported output format"),
                };
                if !request.partition_by.is_empty() && target != "parquet" {
                    bail!("Partitioning requires Parquet output");
                }
                let publication = if directory || !request.partition_by.is_empty() {
                    Publication::directory(&request.output)?
                } else {
                    Publication::new(&request.output)?
                };
                if directory {
                    let mut destinations = std::collections::HashSet::new();
                    for input in &files {
                        let mut relative = input.strip_prefix(&request.input)?.to_path_buf();
                        relative.set_extension(if request.partition_by.is_empty() {
                            target
                        } else {
                            ""
                        });
                        if !destinations.insert(relative) {
                            bail!("Multiple inputs map to the same conversion output");
                        }
                    }
                }
                if directory {
                    fs::create_dir_all(&publication.staging)?;
                }
                let mut rows = 0;
                for input in &files {
                    ctx.check()?;
                    let output = if directory {
                        let mut p = publication
                            .staging
                            .join(input.strip_prefix(&request.input)?);
                        p.set_extension(if request.partition_by.is_empty() {
                            target
                        } else {
                            ""
                        });
                        if let Some(parent) = p.parent() {
                            fs::create_dir_all(parent)?;
                        }
                        p
                    } else {
                        publication.staging.clone()
                    };
                    rows += storage::export(
                        source::prepare(input, ctx)?,
                        &output,
                        target,
                        &request.compression,
                        &request.partition_by,
                        ctx,
                    )?;
                }
                verify_sources(run)?;
                publication.publish(ctx)?;
                run.outputs.push(request.output.display().to_string());
                run.rows_written = Some(rows);
                Ok(WorkflowPayloadV2::Conversion {
                    files_converted: files.len(),
                    output_path: request.output.display().to_string(),
                    rows_written: rows,
                })
            }
        }
    }
}
fn verify_sources(run: &RunReport) -> Result<()> {
    for source in &run.plan.sources {
        source.verify()?;
    }
    Ok(())
}
fn target_for_path(path: &Path) -> Result<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "csv" => Ok("csv"),
        "parquet" | "pq" => Ok("parquet"),
        "ipc" | "arrow" | "feather" => Ok("ipc"),
        _ => bail!("Output extension must be .csv, .parquet, or .ipc"),
    }
}
fn workflow_name(workflow: &WorkflowV2) -> &'static str {
    match workflow {
        WorkflowV2::OpenDataset { .. } => "open_dataset",
        WorkflowV2::Eda { .. } => "eda",
        WorkflowV2::Query { .. } => "query",
        WorkflowV2::Validation { .. } => "validation",
        WorkflowV2::Pipeline { .. } => "pipeline",
        WorkflowV2::Conversion { .. } => "conversion",
    }
}
pub(super) fn workflow_paths(workflow: &WorkflowV2) -> Result<Vec<PathBuf>> {
    Ok(match workflow {
        WorkflowV2::OpenDataset { path } | WorkflowV2::Eda { path, .. } => vec![path.clone()],
        WorkflowV2::Validation { dataset_path, .. } => vec![dataset_path.clone()],
        WorkflowV2::Pipeline { config } => config.sources.iter().map(|s| s.path.clone()).collect(),
        WorkflowV2::Query { request } => {
            let mut paths = request
                .tables
                .iter()
                .map(|s| s.path.clone())
                .collect::<Vec<_>>();
            paths.extend(SqlEngine::referenced_paths(&request.query)?);
            paths.sort();
            paths.dedup();
            paths
        }
        WorkflowV2::Conversion { request } => {
            if request.input.is_dir() {
                let mut paths = vec![];
                collect_supported_files(&request.input, &mut paths)?;
                paths
            } else {
                vec![request.input.clone()]
            }
        }
    })
}

pub(super) fn workflow_paths_with_options(
    workflow: &WorkflowV2,
    options: &ExecutionOptions,
) -> Result<Vec<PathBuf>> {
    if let WorkflowV2::Conversion { request } = workflow {
        if !options.source_snapshots.is_empty() {
            let paths = options
                .source_snapshots
                .keys()
                .filter(|p| p.as_path() == request.input || p.starts_with(&request.input))
                .cloned()
                .collect::<Vec<_>>();
            if !paths.is_empty() {
                return Ok(paths);
            }
        }
    }
    workflow_paths(workflow)
}
