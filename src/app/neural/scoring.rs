//! Apply a saved neural run to another catalog source.
//!
//! Rust copies the source to temporary Parquet and the engine's worker appends
//! prediction columns batch by batch, keeping every source column. Rust then
//! checks the worker output and publishes it as CSV or Parquet.

use super::*;
use anyhow::bail;

#[derive(Debug, Serialize)]
pub struct Scoring {
    pub rows: u64,
    pub prediction: String,
    pub probability: Option<String>,
}

/// `base`, or `base_2`, `base_3`, … when the source already has that column.
fn free_name(taken: &HashSet<String>, base: String) -> String {
    if !taken.contains(&base) {
        return base;
    }
    (2..)
        .map(|suffix| format!("{base}_{suffix}"))
        .find(|name| !taken.contains(name))
        .expect("an unused column name")
}

fn output_format(output: &Path) -> Result<&'static str> {
    let extension = output
        .extension()
        .map(|value| value.to_string_lossy().to_ascii_lowercase());
    match extension.as_deref() {
        Some("csv") => Ok("csv"),
        Some("parquet") => Ok("parquet"),
        _ => bail!("Choose a .csv or .parquet output file"),
    }
}

impl CassandraApp {
    /// The project manifest, after checking that `source` is still registered
    /// in its catalog with the same read settings.
    pub(super) fn registered_source(
        &self,
        root: &Path,
        source: &projects::CatalogEntry,
    ) -> Result<projects::ProjectManifest> {
        let project = self.open_project(root)?.project;
        let registered = project
            .catalog
            .iter()
            .find(|entry| entry.id == source.id && entry.path == source.path)
            .context("The selected source is no longer in the project catalog")?;
        ensure!(
            registered.read_options == source.read_options,
            "The catalog source settings changed. Inspect the source again."
        );
        Ok(project)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn score_neural(
        &self,
        store: &Store,
        run_id: &str,
        source: projects::CatalogEntry,
        output: &Path,
        executable: &Path,
        cancel: Arc<AtomicBool>,
        mut progress: impl FnMut(u64),
    ) -> Result<Scoring> {
        let report = store.read(run_id)?;
        let outcome = report
            .outcome
            .as_ref()
            .filter(|_| report.summary.status == Status::Succeeded)
            .context("This run has no trained model")?;
        let labels = report
            .partitions
            .as_ref()
            .map(|partitions| partitions.labels.clone())
            .context("This run has no data partitions")?;
        ensure!(
            output.is_absolute(),
            "Choose an absolute output path for the predictions"
        );
        let format = output_format(output)?;
        let fingerprint = source
            .fingerprint
            .as_ref()
            .filter(|fingerprint| source.path.is_absolute() && fingerprint.path == source.path)
            .context("Inspect a catalog source before scoring")?;
        source.read_options.validate()?;
        let target = canonical_target(output)?;
        ensure!(
            target != canonical_target(&source.path)?,
            "Choose an output file other than the scored source"
        );
        ensure!(
            !target.starts_with(canonical_target(&store.root()?)?),
            "Choose a destination outside the neural run directory"
        );
        if let Store::Project { root, .. } = store {
            self.registered_source(root, &source)?;
        }

        let ctx = ExecutionContext::new(
            ExecutionOptions {
                mode: ExecutionMode::Chunked,
                ..Default::default()
            },
            cancel,
        )?;
        fingerprint.verify()?;
        let mut scan =
            source::prepare_with_options(&source.path, &ctx, Some(&source.read_options))?;
        let schema = scan.collect_schema()?;
        let prep = &outcome.preprocessing;
        for (index, name) in report.request.predictors.iter().enumerate() {
            let dtype = schema
                .get(name)
                .with_context(|| format!("The source has no predictor column {name}"))?;
            if prep.is_text(index) {
                ensure!(
                    is_text(dtype),
                    "Predictor {name} must be text like the training data"
                );
            } else {
                ensure!(
                    is_numeric(dtype),
                    "Predictor {name} must be numeric or boolean like the training data"
                );
            }
        }
        let taken: HashSet<String> = schema.iter_names().map(|name| name.to_string()).collect();
        let prediction = free_name(&taken, format!("predicted_{}", report.request.target));
        let probability = (report.request.task == Task::Classification).then(|| {
            let mut taken = taken.clone();
            taken.insert(prediction.clone());
            free_name(
                &taken,
                format!("predicted_{}_probability", report.request.target),
            )
        });
        let rows = storage::parquet(
            scan,
            &ctx.workspace.path.join("data.parquet"),
            "uncompressed",
            &ctx,
        )?;
        fingerprint.verify()?;

        let model = report.request.engine.model_file();
        let mut saved = regular_file(&store.run_path(run_id)?.join(model))?;
        std::io::copy(
            &mut saved,
            &mut File::create(ctx.workspace.path.join(model))?,
        )?;
        let scored = worker::predict(
            executable,
            &ctx,
            &report,
            &labels,
            (&prediction, probability.as_deref()),
            &mut progress,
        )?;
        ensure!(
            scored == rows,
            "The neural worker scored {scored} of {rows} rows"
        );

        let predictions = ctx.workspace.path.join("predictions.parquet");
        ensure!(
            regular_file(&predictions).is_ok(),
            "The neural worker wrote no predictions"
        );
        let path = predictions
            .to_str()
            .context("The temporary predictions path is not valid UTF-8")?;
        let mut plan = LazyFrame::scan_parquet(path.into(), ScanArgsParquet::default())?;
        let expected: Vec<String> = schema
            .iter_names()
            .map(|name| name.to_string())
            .chain(std::iter::once(prediction.clone()))
            .chain(probability.clone())
            .collect();
        let written: Vec<String> = plan
            .collect_schema()?
            .iter_names()
            .map(|name| name.to_string())
            .collect();
        ensure!(
            written == expected,
            "The neural worker returned unexpected prediction columns"
        );
        let publication = Publication::new(output)?;
        let exported = storage::export(plan, &publication.staging, format, "snappy", &[], &ctx)?;
        ensure!(
            exported == rows,
            "The predictions have {exported} rows instead of {rows}"
        );
        publication.publish(&ctx)?;
        Ok(Scoring {
            rows,
            prediction,
            probability,
        })
    }
}
