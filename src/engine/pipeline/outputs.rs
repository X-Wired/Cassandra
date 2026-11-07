use super::*;
use crate::execution::{
    ExecutionContext, ExecutionError, ExecutionOptions,
    storage::{self, Publication},
};

fn path_key(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path
    }
}

impl PipelineConfig {
    pub fn effective_outputs(&self) -> Vec<PipelineOutput> {
        if self.outputs.is_empty() {
            return vec![PipelineOutput {
                name: "Output 1".into(),
                sink: self.sink.clone(),
                from_step: None,
                transformations: vec![],
                quality: self.quality.clone(),
            }];
        }
        self.outputs
            .iter()
            .enumerate()
            .map(|(index, output)| {
                let mut output = output.clone();
                if output.name.trim().is_empty() {
                    output.name = format!("Output {}", index + 1);
                }
                output
            })
            .collect()
    }

    pub fn output_config(&self, output: &PipelineOutput) -> Result<Self> {
        let count = output.from_step.unwrap_or(self.transformations.len());
        if count > self.transformations.len() {
            bail!(
                "Output '{}' refers to a shared step that does not exist",
                output.name
            );
        }
        let mut config = self.clone();
        config.outputs.clear();
        config.sink = output.sink.clone();
        config.quality = output.quality.clone();
        config.transformations.truncate(count);
        config
            .transformations
            .extend(output.transformations.clone());
        Ok(config)
    }

    pub fn resolve_output_paths(&mut self, base: &Path) {
        for output in &mut self.outputs {
            if output.sink.path.is_relative() {
                output.sink.path = base.join(&output.sink.path);
            }
            if let Some(gate) = &mut output.quality
                && gate.contract.is_relative()
            {
                gate.contract = base.join(&gate.contract);
            }
        }
    }

    pub fn validate_outputs(&self) -> Result<()> {
        let mut names = std::collections::HashSet::new();
        let mut destinations: Vec<PathBuf> = vec![];
        let contracts = self
            .effective_outputs()
            .into_iter()
            .filter_map(|output| output.quality.map(|gate| gate.contract))
            .collect::<Vec<_>>();
        for output in self.effective_outputs() {
            self.output_config(&output)?;
            if !names.insert(output.name.clone()) {
                bail!("Output names must be unique: '{}'", output.name);
            }
            if output.sink.path.as_os_str().is_empty() {
                bail!("Choose a destination for output '{}'", output.name);
            }
            storage::compression(&output.sink.compression)?;
            if output
                .quality
                .as_ref()
                .is_some_and(|gate| gate.contract.as_os_str().is_empty())
            {
                bail!("Choose a quality contract for output '{}'", output.name);
            }
            let target = path_key(storage::canonical_target(&output.sink.path)?);
            if destinations
                .iter()
                .any(|other| target.starts_with(other) || other.starts_with(&target))
            {
                bail!("Output destinations must be distinct and must not contain each other");
            }
            for source in &self.sources {
                let input = path_key(storage::canonical_target(&source.path)?);
                if (!self.outputs.is_empty() && input == target)
                    || (!output.sink.partition_by.is_empty() && input.starts_with(&target))
                {
                    bail!(
                        "Output '{}' must not replace or contain an input source",
                        output.name
                    );
                }
            }
            if !self.outputs.is_empty() {
                for contract in &contracts {
                    let input = path_key(storage::canonical_target(contract)?);
                    if input == target
                        || (!output.sink.partition_by.is_empty() && input.starts_with(&target))
                    {
                        bail!(
                            "Output '{}' must not replace or contain a quality contract",
                            output.name
                        );
                    }
                }
            }
            destinations.push(target);
        }
        Ok(())
    }
}

pub(super) fn publish_eager(
    config: &PipelineConfig,
    primary: &DataFrame,
    cancelled: &impl Fn() -> bool,
) -> Result<Option<crate::engine::quality::QualityReport>> {
    use crate::engine::quality::{Contract, QualityEngine};
    config.validate_outputs()?;
    let ctx = ExecutionContext::new(ExecutionOptions::default(), Default::default())?;
    let mut staged = vec![];
    let mut first_quality = None;
    for (index, output) in config.effective_outputs().iter().enumerate() {
        if cancelled() {
            bail!(ExecutionError::Cancelled);
        }
        let branch = config.output_config(output)?;
        let mut frame = if index == 0 {
            primary.clone()
        } else {
            PipelineEngine::execute_with_cancel(&branch, cancelled)?
        };
        let quality = output
            .quality
            .as_ref()
            .map(|gate| -> Result<_> {
                QualityEngine::verify_contract(&frame, &Contract::from_file(&gate.contract)?)
            })
            .transpose()?;
        if output
            .quality
            .as_ref()
            .is_some_and(|gate| matches!(gate.mode, QualityGateMode::Enforce))
            && quality.as_ref().is_some_and(|report| !report.all_passed)
        {
            return Err(ContractFailure {
                report: quality.context("Quality report missing")?,
            }
            .into());
        }
        if index == 0 {
            first_quality = quality;
        }
        let publication = if output.sink.partition_by.is_empty() {
            Publication::new(&output.sink.path)?
        } else {
            Publication::directory(&output.sink.path)?
        };
        if output.sink.partition_by.is_empty() {
            SinkEngine::write_parquet_with_compression(
                &mut frame,
                &publication.staging,
                &output.sink.compression,
            )?;
        } else {
            SinkEngine::write_partitioned_parquet(
                &frame,
                &publication.staging,
                &output.sink.partition_by,
                &output.sink.compression,
            )?;
        }
        staged.push(publication);
    }
    if cancelled() {
        bail!(ExecutionError::Cancelled);
    }
    for publication in staged {
        if cancelled() {
            bail!(ExecutionError::Cancelled);
        }
        publication.publish(&ctx)?;
    }
    Ok(first_quality)
}
