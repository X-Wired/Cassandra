use super::*;
use crate::{
    core::source_options::SourceReadOptions,
    execution::{ExecutionContext, ExecutionOptions, SourceFingerprint, source},
};
use calamine::Reader;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceMetadata {
    pub path: PathBuf,
    pub fingerprint: SourceFingerprint,
    pub sheets: Vec<String>,
    pub columns: Vec<(String, String)>,
    pub preview: DataPreview,
    pub read_options: SourceReadOptions,
}

impl CassandraApp {
    pub fn inspect_source(
        &self,
        path: &Path,
        options: SourceReadOptions,
    ) -> Result<SourceMetadata> {
        self.inspect_source_with_cancel(path, options, Default::default())
    }
    pub fn inspect_source_with_cancel(
        &self,
        path: &Path,
        options: SourceReadOptions,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<SourceMetadata> {
        options.validate()?;
        let fingerprint = SourceFingerprint::read(path)?;
        let ctx = ExecutionContext::new(
            ExecutionOptions {
                mode: crate::execution::ExecutionMode::Chunked,
                row_limit: Some(100),
                ..Default::default()
            },
            cancel,
        )?;
        let sheets = if FileFormat::detect(path) == Some(FileFormat::Excel) {
            if source::expanded_bytes(path)? > ctx.limits.memory_bytes {
                // The incremental reader enforces the shared-strings budget below.
                vec![]
            } else {
                calamine::open_workbook_auto(path)?.sheet_names().to_vec()
            }
        } else {
            vec![]
        };
        let mut plan = source::prepare_with_options(path, &ctx, Some(&options))?;
        let schema = plan.collect_schema()?;
        let frame = plan
            .select(
                schema
                    .iter_names()
                    .take(MAX_PREVIEW_COLUMNS)
                    .map(|n| col(n.as_str()))
                    .collect::<Vec<_>>(),
            )
            .limit(100)
            .collect_with_engine(Engine::Streaming)?
            .unwrap_single();
        ctx.check()?;
        fingerprint.verify()?;
        Ok(SourceMetadata {
            path: path.to_path_buf(),
            fingerprint,
            sheets,
            columns: schema
                .iter()
                .map(|(n, t)| (n.to_string(), format!("{t:?}")))
                .collect(),
            preview: frame_preview("inspection", &frame, 0, 100)?,
            read_options: options,
        })
    }
}
