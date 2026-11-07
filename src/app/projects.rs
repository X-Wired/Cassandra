use super::v2::{RunReport, WorkflowPayloadV2, WorkflowRequestV2, WorkflowResponseV2};
use super::*;
use crate::{
    core::source_options::SourceReadOptions,
    execution::{
        ExecutionContext, ExecutionOptions, SourceFingerprint, profile::DatasetProfileV2,
        storage::Publication,
    },
};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageMode {
    #[default]
    References,
    Snapshots,
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Preferences {
    pub storage_mode: StorageMode,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogEntry {
    pub id: String,
    pub alias: String,
    pub path: PathBuf,
    #[serde(default)]
    pub read_options: SourceReadOptions,
    #[serde(default)]
    pub fingerprint: Option<SourceFingerprint>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedQuery {
    pub name: String,
    pub query: String,
    #[serde(default)]
    pub tables: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredSource {
    pub original: SourceFingerprint,
    pub snapshot: PathBuf,
    pub sha256: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectRun {
    pub run: RunReport,
    pub profile: Option<DatasetProfileV2>,
    pub sample_file: Option<PathBuf>,
    pub sources: Vec<StoredSource>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdaReportFormat {
    Interactive,
    Static,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectEdaSettings {
    pub report_format: EdaReportFormat,
    pub report_directory: Option<PathBuf>,
    pub plots_directory: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueryHistoryStatus {
    Running,
    Succeeded,
    Failed,
    Cancelled,
    Interrupted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryHistoryEntry {
    pub id: String,
    pub query: String,
    pub tables: Vec<String>,
    pub executed_at: String,
    pub status: QueryHistoryStatus,
    pub job_id: Option<String>,
    pub duration_ms: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectWorkspace {
    pub query: String,
    #[serde(default)]
    pub query_history: Vec<QueryHistoryEntry>,
    pub tables: Vec<String>,
    pub pipeline: Option<PipelineConfig>,
    pub contract: Option<Contract>,
    pub contract_path: Option<PathBuf>,
    #[serde(default)]
    pub eda: Option<ProjectEdaSettings>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectManifest {
    pub schema_version: u32,
    pub name: String,
    pub storage_mode: Option<StorageMode>,
    #[serde(default)]
    pub catalog: Vec<CatalogEntry>,
    #[serde(default)]
    pub queries: Vec<SavedQuery>,
    #[serde(default)]
    pub pipelines: Vec<PipelineConfig>,
    #[serde(default)]
    pub contracts: Vec<Contract>,
    #[serde(default)]
    pub options: ExecutionOptions,
    #[serde(default)]
    pub history: Vec<ProjectRun>,
    #[serde(default)]
    pub workspace: Option<ProjectWorkspace>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceState {
    pub id: String,
    pub status: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenProject {
    pub project: ProjectManifest,
    pub sources: Vec<SourceState>,
}

fn safe_id(id: &str) -> Result<()> {
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        bail!("Invalid identifier");
    }
    Ok(())
}
fn validate_project(project: &ProjectManifest) -> Result<()> {
    if project.schema_version != 1 {
        bail!(
            "Unsupported project version {}; project was not modified",
            project.schema_version
        );
    }
    project.options.validate()?;
    let (mut ids, mut names) = (
        std::collections::HashSet::new(),
        std::collections::HashSet::new(),
    );
    for source in &project.catalog {
        safe_id(&source.id)?;
        source.read_options.validate()?;
        if source.alias.is_empty()
            || !source
                .alias
                .bytes()
                .enumerate()
                .all(|(i, b)| b.is_ascii_alphabetic() || b == b'_' || (i > 0 && b.is_ascii_digit()))
            || !ids.insert(&source.id)
            || !names.insert(source.alias.to_lowercase())
        {
            bail!("Catalog identifiers and SQL aliases must be unique and valid");
        }
    }
    Ok(())
}
fn owned_path(root: &Path, relative: &Path) -> Result<PathBuf> {
    let root = crate::execution::storage::canonical_target(root)?;
    let target = crate::execution::storage::canonical_target(&root.join(relative))?;
    if !target.starts_with(&root) {
        bail!("Project artifacts must stay inside the project directory");
    }
    Ok(target)
}

fn write_json(path: &Path, value: &impl Serialize, ctx: &ExecutionContext) -> Result<()> {
    let publication = Publication::new(path)?;
    {
        let mut out = fs::File::create(&publication.staging)?;
        serde_json::to_writer_pretty(&mut out, value)?;
        out.flush()?;
        out.sync_all()?;
    }
    publication.publish(ctx)
}
pub fn load_preferences(path: &Path) -> Result<Preferences> {
    if !path.exists() {
        return Ok(Preferences::default());
    }
    Ok(serde_json::from_reader(fs::File::open(path)?)?)
}
pub fn save_preferences(path: &Path, preferences: &Preferences) -> Result<()> {
    write_json(
        path,
        preferences,
        &ExecutionContext::new(Default::default(), Default::default())?,
    )
}

/// Expand selected folders into source files and fingerprint them without loading data.
pub fn discover_project_sources(root: &Path, inputs: &[PathBuf]) -> Result<Vec<SourceFingerprint>> {
    let root = fs::canonicalize(root).context("Opening the project folder")?;
    let mut paths = Vec::new();
    for input in inputs {
        if !input.is_absolute() {
            bail!("Project source paths must be absolute");
        }
        let metadata =
            fs::metadata(input).with_context(|| format!("Opening source {}", input.display()))?;
        if metadata.is_dir() {
            collect_supported_files(input, &mut paths)?;
        } else if metadata.is_file() && FileFormat::detect(input).is_some() {
            paths.push(input.clone());
        } else {
            bail!("Unsupported source: {}", input.display());
        }
    }
    let mut seen = std::collections::HashSet::new();
    let mut sources = Vec::new();
    for path in paths {
        let canonical = fs::canonicalize(&path)?;
        if let Ok(relative) = canonical.strip_prefix(&root)
            && (relative == Path::new("project.json")
                || relative.starts_with("runs")
                || relative.starts_with("snapshots"))
        {
            continue;
        }
        if seen.insert(canonical) {
            sources.push(SourceFingerprint::read(&path)?);
        }
    }
    Ok(sources)
}

impl CassandraApp {
    pub fn create_project(&self, root: &Path, name: String) -> Result<OpenProject> {
        if root.join("project.json").exists() {
            bail!("A project already exists in this folder; open it instead");
        }
        let project = ProjectManifest {
            schema_version: 1,
            name,
            storage_mode: None,
            catalog: vec![],
            queries: vec![],
            pipelines: vec![],
            contracts: vec![],
            options: Default::default(),
            history: vec![],
            workspace: None,
        };
        self.save_project(root, &project)?;
        self.open_project(root)
    }

    pub fn open_project(&self, root: &Path) -> Result<OpenProject> {
        let mut project: ProjectManifest =
            serde_json::from_reader(fs::File::open(root.join("project.json"))?)?;
        validate_project(&project)?;
        for source in &mut project.catalog {
            if source.path.is_relative() {
                source.path = root.join(&source.path);
            }
        }
        let sources = project
            .catalog
            .iter()
            .map(|s| SourceState {
                id: s.id.clone(),
                status: match SourceFingerprint::read(&s.path) {
                    Err(_) => "missing",
                    Ok(actual) => {
                        if s.fingerprint.as_ref().is_some_and(|old| *old != actual) {
                            "changed"
                        } else {
                            "available"
                        }
                    }
                }
                .into(),
            })
            .collect();
        Ok(OpenProject { project, sources })
    }
    pub fn save_project(&self, root: &Path, project: &ProjectManifest) -> Result<()> {
        validate_project(project)?;
        let _write = self
            .project_writes
            .lock()
            .map_err(|_| anyhow!("Project storage unavailable"))?;
        let path = root.join("project.json");
        let mut merged = project.clone();
        if path.exists() {
            let old: ProjectManifest = serde_json::from_reader(fs::File::open(&path)?)?;
            validate_project(&old)?;
            merged.history = old.history;
        }
        write_json(
            &path,
            &merged,
            &ExecutionContext::new(Default::default(), Default::default())?,
        )
    }

    fn append_project_run(&self, root: &Path, history: ProjectRun) -> Result<()> {
        let _write = self
            .project_writes
            .lock()
            .map_err(|_| anyhow!("Project storage unavailable"))?;
        let mut current: ProjectManifest =
            serde_json::from_reader(fs::File::open(root.join("project.json"))?)?;
        validate_project(&current)?;
        if !current
            .history
            .iter()
            .any(|entry| entry.run.run_id == history.run.run_id)
        {
            current.history.push(history);
        }
        current
            .history
            .sort_by_key(|entry| entry.run.started_unix_ms);
        write_json(
            &root.join("project.json"),
            &current,
            &ExecutionContext::new(Default::default(), Default::default())?,
        )
    }
    fn snapshot_source(
        &self,
        root: &Path,
        path: &Path,
        ctx: &ExecutionContext,
    ) -> Result<StoredSource> {
        let original = SourceFingerprint::read(path)?;
        let scratch = owned_path(
            root,
            &PathBuf::from("snapshots").join(format!("capture-{}", crate::execution::unique_id())),
        )?;
        let publication = Publication::new(&scratch)?;
        let mut hash = Sha256::new();
        let mut bytes = 0u64;
        {
            let mut input = fs::File::open(path)?;
            let mut output = fs::File::create(&publication.staging)?;
            let mut buffer = vec![0u8; 1024 * 1024];
            loop {
                ctx.check()?;
                let n = input.read(&mut buffer)?;
                if n == 0 {
                    break;
                }
                bytes += n as u64;
                if bytes > ctx.limits.temp_bytes {
                    bail!(crate::execution::ExecutionError::ResourceLimit(
                        "Snapshot exceeds the configured disk budget".into()
                    ));
                }
                hash.update(&buffer[..n]);
                output.write_all(&buffer[..n])?;
            }
            output.flush()?;
            output.sync_all()?;
        }
        original.verify()?;
        ctx.check()?;
        let sha256 = hash
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let extension = path.extension().and_then(|e| e.to_str()).unwrap_or("data");
        let target = owned_path(
            root,
            &PathBuf::from("snapshots").join(format!("{sha256}.{extension}")),
        )?;
        if target.exists() {
            if fs::symlink_metadata(&target)?.file_type().is_symlink() {
                bail!("Snapshot cannot be a symbolic link");
            }
            let mut h = Sha256::new();
            let mut f = fs::File::open(&target)?;
            let mut buffer = vec![0u8; 1024 * 1024];
            loop {
                ctx.check()?;
                let n = f.read(&mut buffer)?;
                if n == 0 {
                    break;
                }
                h.update(&buffer[..n]);
            }
            if h.finalize()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
                != sha256
            {
                bail!("Stored snapshot failed integrity verification");
            }
        } else {
            // Reuse the staged bytes through the same publication/restore mechanism.
            let destination = Publication::new(&target)?;
            fs::rename(&publication.staging, &destination.staging)
                .context("Preparing snapshot publication")?;
            destination.publish(ctx)?;
        }
        Ok(StoredSource {
            original,
            snapshot: target,
            sha256,
        })
    }
    pub fn run_project_workflow(
        &self,
        root: &Path,
        mut request: WorkflowRequestV2,
        mode: StorageMode,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<WorkflowResponseV2> {
        let project = self.open_project(root)?.project;
        let ctx = ExecutionContext::new(request.options.clone(), cancel.clone())?;
        let mut copies = vec![];
        if !request.options.source_snapshots.is_empty() {
            for (original, snapshot) in &request.options.source_snapshots {
                let stored = project
                    .history
                    .iter()
                    .flat_map(|h| &h.sources)
                    .find(|s| &s.original.path == original && &s.snapshot == snapshot)
                    .context("Snapshot is not recorded in this project")?;
                let mut hash = Sha256::new();
                let mut file = fs::File::open(snapshot)?;
                let mut buffer = vec![0u8; 1024 * 1024];
                loop {
                    ctx.check()?;
                    let n = file.read(&mut buffer)?;
                    if n == 0 {
                        break;
                    }
                    hash.update(&buffer[..n]);
                }
                if hash
                    .finalize()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>()
                    != stored.sha256
                {
                    bail!("Snapshot integrity check failed");
                }
                copies.push(stored.clone());
            }
        } else if project.storage_mode.unwrap_or(mode) == StorageMode::Snapshots {
            let paths = super::v2::workflow_paths(&request.workflow)?;
            let mut seen = std::collections::HashSet::new();
            let mut total = 0u64;
            for path in &paths {
                if seen.insert(path) {
                    total = total
                        .checked_add(SourceFingerprint::read(path)?.bytes)
                        .context("Snapshot size overflow")?;
                }
            }
            if total > ctx.limits.temp_bytes {
                bail!(crate::execution::ExecutionError::ResourceLimit(
                    "Combined snapshot sources exceed the configured disk budget".into()
                ));
            }
            for path in paths {
                if request.options.source_snapshots.contains_key(&path) {
                    continue;
                }
                let source = self.snapshot_source(root, &path, &ctx)?;
                request
                    .options
                    .source_snapshots
                    .insert(path, source.snapshot.clone());
                copies.push(source);
            }
        }
        let contract_paths = match &request.workflow {
            super::v2::WorkflowV2::Validation { rules_path, .. } => vec![rules_path.clone()],
            super::v2::WorkflowV2::Pipeline { config } => config
                .effective_outputs()
                .into_iter()
                .filter_map(|output| output.quality.map(|gate| gate.contract))
                .collect(),
            _ => vec![],
        };
        for path in contract_paths {
            if !request.options.contracts.contains_key(&path) {
                request
                    .options
                    .contracts
                    .insert(path.clone(), Contract::from_file(&path)?);
            }
        }
        let mut response = self.run_workflow_v2(request, cancel)?;
        let profiled = (|| -> Result<Option<(DatasetProfileV2, DataFrame)>> {
            match &response.result {
                Some(
                    WorkflowPayloadV2::Profile { profile }
                    | WorkflowPayloadV2::Pipeline { profile, .. },
                ) => Ok(Some((
                    (**profile).clone(),
                    self.session_sample(&profile.dataset_id)?,
                ))),
                Some(WorkflowPayloadV2::Query { preview, .. }) => {
                    let session = self
                        .disk_frames
                        .lock()
                        .map_err(|_| anyhow!("Dataset store unavailable"))?
                        .get(&preview.dataset_id)
                        .cloned()
                        .context("Query session not found")?;
                    let plan = crate::core::loader::scan_file(&session.path, None)?;
                    Ok(Some(crate::execution::profile::profile_with_sample(
                        plan,
                        &preview.dataset_id,
                        "Query result",
                        preview.clone(),
                        &ctx,
                    )?))
                }
                _ => Ok(None),
            }
        })();
        let mut profile = None;
        let mut sample_file = None;
        match profiled {
            Ok(Some((saved, mut sample))) => {
                let relative =
                    PathBuf::from("runs").join(format!("{}.sample.parquet", response.run_id));
                let saved_sample = (|| -> Result<()> {
                    let publication = Publication::new(&owned_path(root, &relative)?)?;
                    SinkEngine::write_parquet(&mut sample, &publication.staging)?;
                    publication.publish(&ctx)
                })();
                match saved_sample {
                    Ok(()) => {
                        profile = Some(saved);
                        sample_file = Some(relative);
                    }
                    Err(error) => response
                        .run
                        .warnings
                        .push(format!("Profile sample was not saved: {error:#}")),
                }
            }
            Ok(None) => {}
            Err(error) => response
                .run
                .warnings
                .push(format!("Profile sample was not saved: {error:#}")),
        }
        // Persist terminal outcomes even if late cancellation prevented optional sampling.
        let history_ctx = ExecutionContext::new(Default::default(), Default::default())?;
        let persist = (|| -> Result<()> {
            let history = ProjectRun {
                run: response.run.clone(),
                profile,
                sample_file,
                sources: copies,
            };
            write_json(
                &owned_path(
                    root,
                    &PathBuf::from("runs").join(format!("{}.json", response.run_id)),
                )?,
                &history,
                &history_ctx,
            )?;
            self.append_project_run(root, history)
        })();
        if let Err(error) = persist {
            response.run.warnings.push(format!(
                "Workflow outcome retained, but project history could not be saved: {error:#}"
            ));
        }
        Ok(response)
    }
    pub(super) fn load_saved_profile(
        &self,
        root: &Path,
        id: &str,
    ) -> Result<(DatasetProfileV2, DataFrame)> {
        safe_id(id)?;
        self.open_project(root)?;
        let history: ProjectRun = serde_json::from_reader(fs::File::open(
            root.join("runs").join(format!("{id}.json")),
        )?)?;
        let profile = history
            .profile
            .context("Saved run has no dataset profile")?;
        let relative = history.sample_file.context("Saved run has no sample")?;
        let sample = fs::canonicalize(root.join(relative))?;
        if !sample.starts_with(fs::canonicalize(root)?) {
            bail!("Sample path must remain inside the project");
        }
        Ok((profile, crate::core::loader::load_data(&sample, None)?))
    }
    pub fn replay_project_run(
        &self,
        root: &Path,
        id: &str,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<WorkflowResponseV2> {
        safe_id(id)?;
        let project = self.open_project(root)?.project;
        let history = project
            .history
            .iter()
            .find(|h| h.run.run_id == id)
            .context("Saved run not found")?;
        if history.sources.is_empty() {
            for source in &history.run.plan.sources {
                source.verify()?;
            }
        }
        self.run_project_workflow(
            root,
            WorkflowRequestV2 {
                options: history.run.options.clone(),
                workflow: history.run.configuration.clone(),
            },
            StorageMode::References,
            cancel,
        )
    }
    pub fn delete_project_run(&self, root: &Path, id: &str) -> Result<()> {
        safe_id(id)?;
        let _write = self
            .project_writes
            .lock()
            .map_err(|_| anyhow!("Project storage unavailable"))?;
        let mut project: ProjectManifest =
            serde_json::from_reader(fs::File::open(root.join("project.json"))?)?;
        validate_project(&project)?;
        // Only known run artifacts are removed, never original data or shared snapshots.
        project.history.retain(|run| run.run.run_id != id);
        write_json(
            &root.join("project.json"),
            &project,
            &ExecutionContext::new(Default::default(), Default::default())?,
        )?;
        for extension in ["json", "sample.parquet"] {
            let p = root.join("runs").join(format!("{id}.{extension}"));
            if p.exists() {
                if !fs::canonicalize(&p)?.starts_with(fs::canonicalize(root)?) {
                    bail!("Run artifact must remain inside the project");
                }
                fs::remove_file(p)?;
            }
        }
        Ok(())
    }
}
