use super::*;
use std::sync::atomic::AtomicUsize;

/// Resolve existing ancestors without creating the destination during preflight.
pub fn canonical_target(path: &Path) -> Result<PathBuf> {
    let absolute = std::path::absolute(path)?;
    let mut ancestor = absolute.as_path();
    let mut tail = Vec::new();
    while !ancestor.exists() {
        tail.push(
            ancestor
                .file_name()
                .context("Invalid destination")?
                .to_os_string(),
        );
        ancestor = ancestor
            .parent()
            .context("Destination has no existing ancestor")?;
    }
    let mut target = fs::canonicalize(ancestor)?;
    for component in tail.into_iter().rev() {
        target.push(component);
    }
    let mut normalized = PathBuf::new();
    for c in target.components() {
        match c {
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            std::path::Component::CurDir => {}
            c => normalized.push(c.as_os_str()),
        }
    }
    #[cfg(windows)]
    {
        normalized = PathBuf::from(normalized.to_string_lossy().to_lowercase());
    }
    Ok(normalized)
}
pub fn reject_directory_overlap(input: &Path, output: &Path) -> Result<()> {
    let input = canonical_target(input)?;
    let output = canonical_target(output)?;
    if input.starts_with(&output) || output.starts_with(&input) {
        bail!(ExecutionError::InvalidOptions(
            "Input and output directories must not contain one another".into()
        ));
    }
    Ok(())
}
pub fn reject_output_containing_sources(output: &Path, sources: &[PathBuf]) -> Result<()> {
    let output = canonical_target(output)?;
    for source in sources {
        if canonical_target(source)?.starts_with(&output) {
            bail!(ExecutionError::InvalidOptions(
                "Output directory must not contain an input source".into()
            ));
        }
    }
    Ok(())
}

/// Only this freshly-created directory is recursively removed by this owner.
#[derive(Debug)]
pub struct Workspace {
    pub path: PathBuf,
    next: AtomicUsize,
    pub peak_bytes: AtomicU64,
    pub external_runs: AtomicU64,
    pub external_sort_bytes: AtomicU64,
}
impl Workspace {
    pub fn new(parent: Option<&Path>) -> Result<Self> {
        let parent = parent
            .map(Path::to_path_buf)
            .unwrap_or_else(std::env::temp_dir);
        fs::create_dir_all(&parent)?;
        let path = parent.join(format!("cassandra-{}", unique_id()));
        fs::create_dir(&path)?;
        Ok(Self {
            path,
            next: AtomicUsize::new(0),
            peak_bytes: AtomicU64::new(0),
            external_runs: AtomicU64::new(0),
            external_sort_bytes: AtomicU64::new(0),
        })
    }
    pub fn file(&self, extension: &str) -> PathBuf {
        self.path.join(format!(
            "artifact-{}.{}",
            self.next.fetch_add(1, Ordering::Relaxed),
            extension
        ))
    }
    pub fn cleanup_except(&self, retained: &[PathBuf]) -> Result<()> {
        for entry in fs::read_dir(&self.path)? {
            let path = entry?.path();
            if !retained.contains(&path) {
                remove_owned(&path)?;
            }
        }
        Ok(())
    }
    pub fn check_budget(&self, limit: u64) -> Result<()> {
        fn size(p: &Path) -> Result<u64> {
            let mut n = 0u64;
            for e in fs::read_dir(p)? {
                let e = e?;
                let m = e.metadata()?;
                n = n.saturating_add(if m.is_dir() {
                    size(&e.path())?
                } else {
                    m.len()
                });
            }
            Ok(n)
        }
        let bytes = size(&self.path)?;
        self.peak_bytes.fetch_max(bytes, Ordering::Relaxed);
        if bytes > limit {
            bail!(ExecutionError::ResourceLimit(format!(
                "temporary files exceed {limit} bytes"
            )));
        }
        Ok(())
    }
}
impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// Staging resides beside the destination so publication stays on one filesystem.
pub struct Publication {
    pub staging: PathBuf,
    destination: PathBuf,
    backup: PathBuf,
    published: bool,
    directory: bool,
}
impl Publication {
    pub fn new(destination: &Path) -> Result<Self> {
        Self::for_target(destination, false)
    }
    pub fn directory(destination: &Path) -> Result<Self> {
        Self::for_target(destination, true)
    }
    fn for_target(destination: &Path, directory: bool) -> Result<Self> {
        let destination = std::path::absolute(destination)?;
        validate_output_kind(&destination, directory)?;
        let parent = destination.parent().context("Output must have a parent")?;
        fs::create_dir_all(parent)?;
        let name = destination
            .file_name()
            .context("Output must name a file or directory")?
            .to_string_lossy();
        let id = unique_id();
        Ok(Self {
            staging: parent.join(format!(".{name}.{id}.staging")),
            backup: parent.join(format!(".{name}.{id}.backup")),
            destination,
            published: false,
            directory,
        })
    }
    /// Publish a new file without replacing any existing source.
    pub fn publish_new(self, ctx: &ExecutionContext) -> Result<()> {
        ctx.check()?;
        if fs::hard_link(&self.staging, &self.destination).is_err() {
            // Some removable/network filesystems do not support hard links.
            // Exclusive creation also prevents overwriting a concurrently created file.
            let mut destination = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&self.destination)
                .context("Creating a new selected-data file")?;
            let copied = (|| -> Result<()> {
                let mut source = fs::File::open(&self.staging)?;
                let mut buffer = vec![0; 1024 * 1024];
                use std::io::{Read, Write};
                loop {
                    ctx.check()?;
                    let count = source.read(&mut buffer)?;
                    if count == 0 {
                        break;
                    }
                    destination.write_all(&buffer[..count])?;
                }
                destination.sync_all()?;
                Ok(())
            })();
            drop(destination);
            if let Err(error) = copied {
                let _ = fs::remove_file(&self.destination);
                return Err(error);
            }
        }
        // Drop removes the staging link; the published file keeps its contents.
        Ok(())
    }
    pub fn publish(mut self, ctx: &ExecutionContext) -> Result<()> {
        ctx.check()?;
        validate_output_kind(&self.destination, self.directory)?;
        validate_output_kind(&self.staging, self.directory)?;
        let had_original = self.destination.exists();
        if had_original {
            fs::rename(&self.destination, &self.backup).context("Backing up existing output")?;
        }
        if let Err(e) = fs::rename(&self.staging, &self.destination) {
            if had_original {
                fs::rename(&self.backup, &self.destination).with_context(|| {
                    format!(
                        "Publication failed ({e}); restore output from {}",
                        self.backup.display()
                    )
                })?;
            }
            return Err(e).context("Publishing staged output");
        }
        self.published = true;
        if had_original && let Err(e) = remove_owned(&self.backup) {
            log::warn!(
                "Output published; old backup retained at {}: {e}",
                self.backup.display()
            );
        }
        Ok(())
    }
}
fn validate_output_kind(path: &Path, directory: bool) -> Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e).context("Inspecting output destination"),
    };
    if metadata.file_type().is_symlink()
        || metadata.is_dir() != directory
        || (!directory && (!metadata.is_file() || metadata.permissions().readonly()))
    {
        bail!(ExecutionError::InvalidOptions(format!(
            "Output {} must be a writable {} and cannot be a symbolic link",
            path.display(),
            if directory { "directory" } else { "file" }
        )));
    }
    Ok(())
}
fn remove_owned(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        fs::remove_dir_all(path)
    } else if path.exists() {
        fs::remove_file(path)
    } else {
        Ok(())
    }
}
impl Drop for Publication {
    fn drop(&mut self) {
        if !self.published {
            let _ = remove_owned(&self.staging);
        }
    }
}

pub fn compression(name: &str) -> Result<ParquetCompression> {
    match name.to_ascii_lowercase().as_str() {
        "snappy" => Ok(ParquetCompression::Snappy),
        "zstd" => Ok(ParquetCompression::Zstd(None)),
        "none" | "uncompressed" => Ok(ParquetCompression::Uncompressed),
        _ => bail!("Unsupported Parquet compression '{name}'"),
    }
}

pub fn parquet(plan: LazyFrame, path: &Path, codec: &str, ctx: &ExecutionContext) -> Result<u64> {
    let mut schema_plan = plan.clone();
    let schema = schema_plan.collect_schema()?;
    let writer = ParquetWriter::new(fs::File::create(path)?)
        .with_compression(compression(codec)?)
        .batched(&schema)?;
    let (writer, rows) = fold_batches(plan, ctx, (writer, 0u64), |state, df| {
        state.0.write_batch(&df)?;
        state.1 += df.height() as u64;
        Ok(())
    })?;
    writer.finish()?;
    drop(writer);
    ctx.check()?;
    Ok(rows)
}

pub fn export(
    plan: LazyFrame,
    path: &Path,
    target: &str,
    codec: &str,
    partitions: &[String],
    ctx: &ExecutionContext,
) -> Result<u64> {
    if !partitions.is_empty() {
        if target != "parquet" {
            bail!("Partitioning requires Parquet output");
        }
        fs::create_dir_all(path)?;
        let output = path.to_path_buf();
        let columns = partitions.to_vec();
        let codec = codec.to_owned();
        return fold_batches(plan, ctx, (0u64, 0u64), move |state, df| {
            let batchdir = output.join(format!(".batch-{}", state.0));
            crate::engine::sink::SinkEngine::write_partitioned_parquet(
                &df, &batchdir, &columns, &codec,
            )?;
            fn move_files(from: &Path, to: &Path, batch: u64) -> Result<()> {
                fs::create_dir_all(to)?;
                for entry in fs::read_dir(from)? {
                    let entry = entry?;
                    let src = entry.path();
                    if src.is_dir() {
                        move_files(&src, &to.join(entry.file_name()), batch)?;
                    } else {
                        fs::rename(
                            &src,
                            to.join(format!(
                                "batch-{batch}-{}",
                                entry.file_name().to_string_lossy()
                            )),
                        )?;
                    }
                }
                Ok(())
            }
            move_files(&batchdir, &output, state.0)?;
            fs::remove_dir_all(batchdir)?;
            state.0 += 1;
            state.1 += df.height() as u64;
            Ok(())
        })
        .map(|s| s.1);
    }
    match target {
        "parquet" => parquet(plan, path, codec, ctx),
        "csv" => {
            let mut file = fs::File::create(path)?;
            let schema = plan.clone().collect_schema()?;
            CsvWriter::new(&mut file).finish(&mut DataFrame::empty_with_schema(&schema))?;
            fold_batches(plan, ctx, (file, 0u64), |s, mut df| {
                CsvWriter::new(&mut s.0)
                    .include_header(false)
                    .finish(&mut df)?;
                s.1 += df.height() as u64;
                Ok(())
            })
            .map(|s| s.1)
        }
        "ipc" | "arrow" => {
            let mut schema_plan = plan.clone();
            let schema = schema_plan.collect_schema()?;
            let fields = polars_arrow::io::ipc::write::default_ipc_fields(
                schema.to_arrow(CompatLevel::newest()).iter_values(),
            );
            let writer = IpcWriter::new(fs::File::create(path)?).batched(&schema, fields)?;
            let (mut writer, rows) = fold_batches(plan, ctx, (writer, 0u64), |s, df| {
                s.0.write_batch(&df)?;
                s.1 += df.height() as u64;
                Ok(())
            })?;
            writer.finish()?;
            Ok(rows)
        }
        _ => bail!("Unsupported output format '{target}'"),
    }
}
