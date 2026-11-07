use super::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipelineOutputResult {
    pub name: String,
    pub output_path: String,
    pub rows: u64,
    pub published: bool,
    pub quality: Option<QualityReport>,
}

pub(super) fn execute(
    app: &CassandraApp,
    config: &PipelineConfig,
    ctx: &ExecutionContext,
    run: &mut RunReport,
    created: &mut Vec<String>,
) -> Result<WorkflowPayloadV2> {
    config.validate_outputs()?;
    let outputs = config.effective_outputs();
    let mut results: Vec<PipelineOutputResult> = vec![];
    let mut publications = vec![];
    let mut primary_snapshot = None;
    let mut blocked = vec![];
    for (index, output) in outputs.iter().enumerate() {
        ctx.check()?;
        let start = Instant::now();
        let plan = chunked::execute(&config.output_config(output)?, ctx)?;
        let snapshot = ctx.workspace.file("parquet");
        let rows = storage::parquet(plan, &snapshot, "zstd", ctx)?;
        verify_sources(run)?;
        run.stages.push(RunStage {
            name: format!("transform: {}", output.name),
            duration_ms: start.elapsed().as_millis() as u64,
        });
        let plan = crate::core::loader::scan_file(&snapshot, None)?;
        let quality = output
            .quality
            .as_ref()
            .map(|gate| -> Result<_> {
                let contract = match ctx.options.contracts.get(&gate.contract) {
                    Some(contract) => contract.clone(),
                    None => Contract::from_file(&gate.contract)?,
                };
                QualityEngine::verify_lazy(plan.clone(), &contract, ctx)
            })
            .transpose()?;
        let enforced_failure = output
            .quality
            .as_ref()
            .is_some_and(|gate| matches!(gate.mode, QualityGateMode::Enforce))
            && quality.as_ref().is_some_and(|report| !report.all_passed);
        if enforced_failure {
            blocked.push(output.name.clone());
        } else {
            let publication = if output.sink.partition_by.is_empty() {
                Publication::new(&output.sink.path)?
            } else {
                Publication::directory(&output.sink.path)?
            };
            storage::export(
                plan,
                &publication.staging,
                "parquet",
                &output.sink.compression,
                &output.sink.partition_by,
                ctx,
            )?;
            publications.push((index, publication));
        }
        if index == 0 {
            primary_snapshot = Some(snapshot);
        }
        results.push(PipelineOutputResult {
            name: output.name.clone(),
            output_path: output.sink.path.display().to_string(),
            rows,
            published: false,
            quality,
        });
    }
    verify_sources(run)?;
    let quality = results
        .iter()
        .filter_map(|output| output.quality.as_ref())
        .find(|report| !report.all_passed)
        .cloned()
        .or_else(|| results[0].quality.clone());
    run.quality = quality.clone();
    let profile = app.freeze_and_profile(
        crate::core::loader::scan_file(
            &primary_snapshot.context("Primary output snapshot missing")?,
            None,
        )?,
        &results[0].output_path,
        ctx,
        created,
    )?;
    if blocked.is_empty() {
        run.rows_written = Some(0);
        for (index, publication) in publications {
            verify_sources(run)?;
            publication.publish(ctx)?;
            results[index].published = true;
            run.outputs.push(results[index].output_path.clone());
            run.rows_written = Some(
                run.rows_written
                    .unwrap_or(0)
                    .checked_add(results[index].rows)
                    .context("Pipeline output row count overflow")?,
            );
        }
    } else {
        run.status = "failed".into();
        run.error = Some(RunError {
            code: "contract_failed".into(),
            message: format!(
                "Output contract failed for {}; no outputs were published",
                blocked.join(", ")
            ),
        });
    }
    Ok(WorkflowPayloadV2::Pipeline {
        profile: Box::new(profile),
        output_path: results[0].output_path.clone(),
        quality,
        outputs: results,
    })
}
