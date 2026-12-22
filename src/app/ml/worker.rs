use super::*;
use crate::app::python_worker::{self, MAX_FRAME, RunLimit, Timeouts};
use std::time::Duration;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Message {
    Ready {
        protocol: u32,
        versions: BTreeMap<String, String>,
    },
    Progress {
        stage: Stage,
        model_index: usize,
    },
    Result {
        #[serde(flatten)]
        training: TrainingResult,
    },
    Error {
        message: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Stage {
    Fitting,
    Evaluating,
}

pub(super) fn probe(executable: &Path) -> Result<()> {
    exchange(executable, None, &mut |_, _| {}).map(|_| ())
}

pub(super) fn train(
    executable: &Path,
    ctx: &ExecutionContext,
    request: &Request,
    progress: &mut impl FnMut(&str, Option<usize>),
) -> Result<(BTreeMap<String, String>, TrainingResult)> {
    let message = serde_json::json!({
        "protocol": PROTOCOL, "task": request.task, "seed": request.seed,
        "split": request.split, "target": request.target, "predictors": request.predictors,
        "models": request.models, "memory_bytes": ctx.limits.memory_bytes,
    });
    let mut bytes = serde_json::to_vec(&message)?;
    ensure!(
        bytes.len() < MAX_FRAME,
        "Training request exceeds the protocol limit"
    );
    bytes.push(b'\n');
    let (versions, training) = exchange(
        executable,
        Some((ctx, bytes, request.models.len())),
        progress,
    )?;
    let training = training.context("The ML service returned no training result")?;
    ensure!(
        training.models.len() == request.models.len()
            && training
                .features
                .iter()
                .map(|feature| &feature.name)
                .eq(&request.predictors)
            && training.train_rows >= 2
            && training.test_rows >= 2,
        "The ML service returned an invalid training result"
    );
    for model in &training.models {
        if let Some(plots) = &model.plots {
            validate_plots(plots, request.task, &model.diagnostic)?;
        }
        match &model.diagnostic {
            Some(Diagnostic::Classification { labels, matrix }) => ensure!(
                request.task == Task::Classification
                    && model.error.is_none()
                    && (2..=50).contains(&labels.len())
                    && matrix.len() == labels.len()
                    && matrix.iter().all(|row| row.len() == labels.len()),
                "Invalid confusion matrix"
            ),
            Some(Diagnostic::Regression {
                actual,
                predicted,
                residual,
            }) => ensure!(
                request.task == Task::Regression
                    && model.error.is_none()
                    && (1..=1000).contains(&actual.len())
                    && predicted.len() == actual.len()
                    && residual.len() == actual.len(),
                "Invalid regression diagnostics"
            ),
            Some(Diagnostic::Clustering {
                x,
                y,
                labels,
                components,
                clusters,
                silhouette_rows,
            }) => ensure!(
                request.task == Task::Clustering
                    && model.error.is_none()
                    && (1..=1000).contains(&x.len())
                    && x.len() == y.len()
                    && x.len() == labels.len()
                    && (1..=2).contains(components)
                    && clusters.len() <= 20
                    && *silhouette_rows <= 2000,
                "Invalid clustering diagnostics"
            ),
            None => ensure!(
                model.error.is_some(),
                "A failed model must include an error"
            ),
        }
    }
    Ok((versions, training))
}

fn validate_plots(plots: &PlotData, task: Task, diagnostic: &Option<Diagnostic>) -> Result<()> {
    let rows = plots.predicted.len();
    let values =
        |values: &[f64]| values.len() == rows && values.iter().all(|value| value.is_finite());
    ensure!(
        (1..=150).contains(&rows)
            && values(&plots.predicted)
            && plots.features.len() <= 6
            && plots.features.iter().all(|feature| !feature.name.is_empty()
                && feature.name.len() <= 512
                && feature.values.len() == rows
                && feature
                    .values
                    .iter()
                    .all(|value| value.is_none_or(f64::is_finite)))
            && match (&plots.actual, task) {
                (None, Task::Clustering) => true,
                (Some(actual), Task::Classification | Task::Regression) => values(actual),
                _ => false,
            },
        "Invalid scatter diagnostics"
    );
    if let Some(projection) = &plots.projection {
        ensure!(
            task == Task::Classification
                && values(&projection.x)
                && values(&projection.y)
                && (1..=2).contains(&projection.components),
            "Invalid class projection"
        );
    }
    if let Some(Diagnostic::Classification { labels, .. }) = diagnostic {
        ensure!(
            plots
                .predicted
                .iter()
                .chain(plots.actual.iter().flatten())
                .all(|value| value.fract() == 0. && *value >= 0. && *value < labels.len() as f64),
            "Invalid scatter classes"
        );
    }
    if task == Task::Clustering {
        ensure!(
            plots
                .predicted
                .iter()
                .all(|value| value.fract() == 0. && (0.0..20.0).contains(value)),
            "Invalid scatter clusters"
        );
    }
    if let Some(importance) = &plots.importance {
        ensure!(
            importance.features.len() <= 20
                && importance
                    .features
                    .iter()
                    .all(|feature| !feature.name.is_empty()
                        && feature.name.len() <= 640
                        && feature.value.is_finite()
                        && feature.value >= 0.),
            "Invalid feature importance"
        );
    }
    Ok(())
}

#[cfg(test)]
mod plot_tests {
    use super::*;

    #[test]
    fn plot_payloads_accept_legacy_reports_and_validate_aligned_bounded_samples() {
        let legacy: ModelResult = serde_json::from_value(serde_json::json!({
            "metrics": {}, "diagnostic": null, "error": "failed", "warnings": []
        }))
        .unwrap();
        assert!(legacy.plots.is_none());
        let mut plots: PlotData = serde_json::from_value(serde_json::json!({
            "features": [{"name":"x","values":[1,null]}], "actual":[0,1], "predicted":[0,0],
            "projection":{"x":[0,1],"y":[0,0],"components":1},
            "importance":{"method":"absolute_coefficient","features":[{"name":"numeric__x","value":0.2}]}
        })).unwrap();
        let diagnostic = Some(Diagnostic::Classification {
            labels: vec!["a".into(), "b".into()],
            matrix: vec![vec![1, 0], vec![1, 0]],
        });
        validate_plots(&plots, Task::Classification, &diagnostic).unwrap();
        plots.predicted[0] = 2.;
        assert!(validate_plots(&plots, Task::Classification, &diagnostic).is_err());
        plots.predicted[0] = 0.;
        plots.features[0].values.pop();
        assert!(validate_plots(&plots, Task::Classification, &diagnostic).is_err());
        plots.features[0].values.push(Some(f64::NAN));
        assert!(validate_plots(&plots, Task::Classification, &diagnostic).is_err());
        plots.features.clear();
        plots.predicted = vec![0.; 151];
        assert!(validate_plots(&plots, Task::Classification, &diagnostic).is_err());
    }
}

fn exchange(
    executable: &Path,
    train: Option<(&ExecutionContext, Vec<u8>, usize)>,
    progress: &mut impl FnMut(&str, Option<usize>),
) -> Result<(BTreeMap<String, String>, Option<TrainingResult>)> {
    ensure!(
        executable.is_absolute() && executable.is_file(),
        "The local ML service is missing. Install the Cassandra package with Machine Learning."
    );
    let model_count = train.as_ref().map_or(0, |(_, _, count)| *count);
    let training_input = train.map(|(ctx, bytes, _)| (ctx, "--train", bytes));
    let mut versions = None;
    let mut training = None;
    python_worker::exchange(
        executable,
        None,
        training_input,
        Timeouts {
            start: Duration::from_secs(30),
            run: RunLimit::Total(Duration::from_secs(3600)),
        },
        "ML service",
        |message| {
            match message {
                Message::Ready {
                    protocol,
                    versions: found,
                } => {
                    ensure!(
                        protocol == PROTOCOL && versions.is_none(),
                        "Incompatible ML service protocol"
                    );
                    versions = Some(found);
                }
                Message::Progress { stage, model_index } => {
                    ensure!(
                        versions.is_some() && model_index < model_count && training.is_none(),
                        "Invalid ML progress"
                    );
                    let stage = match stage {
                        Stage::Fitting => "fitting",
                        Stage::Evaluating => "evaluating",
                    };
                    progress(stage, Some(model_index));
                }
                Message::Result { training: result } => {
                    ensure!(
                        versions.is_some() && model_count != 0 && training.is_none(),
                        "Unexpected ML result"
                    );
                    training = Some(result);
                }
                Message::Error { message } => bail!("ML service: {message}"),
            }
            Ok(versions.is_some())
        },
    )?;
    Ok((
        versions.context("The local ML service did not report its protocol version")?,
        training,
    ))
}
