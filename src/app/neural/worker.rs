use super::*;
use crate::app::python_worker::{self, MAX_FRAME, RunLimit, Timeouts};
use anyhow::bail;
use std::time::Duration;

const TIMEOUTS: Timeouts = Timeouts {
    start: Duration::from_secs(90),
    // Epochs report progress, so only a worker that goes silent is stopped.
    run: RunLimit::Idle(Duration::from_secs(3600)),
};

fn entry_script(engine: Engine, executable: &Path) -> Option<PathBuf> {
    if executable
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("python.exe"))
    {
        return executable.parent().map(|parent| {
            parent
                .join("worker")
                .join(format!("{}_worker.py", engine.name()))
        });
    }
    None
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Message {
    Ready {
        protocol: u32,
        engine: Engine,
        version: String,
        devices: Vec<Device>,
        #[serde(default)]
        data_techniques: bool,
        #[serde(default)]
        text_predictors: bool,
        #[serde(default)]
        scoring: bool,
    },
    Device {
        device: Device,
    },
    Prepared {
        #[serde(flatten)]
        partitions: Partitions,
    },
    Epoch {
        #[serde(flatten)]
        point: Epoch,
    },
    Evaluating,
    Result {
        #[serde(flatten)]
        outcome: Outcome,
    },
    Progress {
        rows: u64,
    },
    Scored {
        rows: u64,
    },
    Error {
        message: String,
    },
}

fn validate_ready(protocol: u32, found: Engine, version: &str, expected: Engine) -> Result<()> {
    ensure!(
        protocol == PROTOCOL && found == expected && !version.is_empty() && version.len() <= 128,
        "Incompatible neural worker protocol"
    );
    Ok(())
}

pub fn capabilities(engine: Engine, executable: &Path) -> Capabilities {
    let mut found = None;
    let script = entry_script(engine, executable);
    let result = python_worker::exchange(
        executable,
        script.as_deref(),
        None,
        TIMEOUTS,
        "neural worker",
        |message| {
            match message {
                Message::Ready {
                    protocol,
                    engine: reported,
                    version,
                    devices,
                    data_techniques,
                    text_predictors,
                    scoring,
                } => {
                    validate_ready(protocol, reported, &version, engine)?;
                    ensure!(
                        found.is_none()
                            && !devices.is_empty()
                            && devices.len() <= 33
                            && devices[0].id == "cpu"
                            && devices.iter().all(|device| device.valid(engine))
                            && devices
                                .iter()
                                .map(|device| &device.id)
                                .collect::<HashSet<_>>()
                                .len()
                                == devices.len(),
                        "Invalid neural device list"
                    );
                    found = Some((version, devices, data_techniques, text_predictors, scoring));
                }
                Message::Error { message } => bail!("{message}"),
                _ => bail!("Unexpected response from neural capability probe"),
            }
            Ok(true)
        },
    )
    .and_then(|()| found.context("The neural worker returned no capabilities"));
    match result {
        Ok((version, devices, data_techniques, text_predictors, scoring)) => Capabilities {
            engine,
            version: Some(version),
            devices,
            error: None,
            data_techniques,
            text_predictors,
            scoring,
        },
        Err(error) => Capabilities {
            engine,
            version: None,
            devices: vec![],
            error: Some(format!("{error:#}")),
            data_techniques: false,
            text_predictors: false,
            scoring: false,
        },
    }
}

pub(super) fn train(
    executable: &Path,
    ctx: &ExecutionContext,
    report: &mut Report,
    rows: u64,
    text: &[bool],
    progress: &mut impl FnMut(&Progress),
) -> Result<()> {
    let mut request = serde_json::to_vec(&serde_json::json!({
        "protocol": PROTOCOL, "memory_bytes": ctx.limits.memory_bytes,
        "request": {
            "engine": report.request.engine, "device": report.request.device,
            "task": report.request.task, "predictors": report.request.predictors,
            "target": report.request.target, "hidden_layers": report.request.hidden_layers,
            "training": report.request.training, "data_options": report.request.data_options,
        },
    }))?;
    ensure!(
        request.len() < MAX_FRAME,
        "Neural configuration exceeds the protocol limit"
    );
    request.push(b'\n');
    let mut evaluating = false;
    let script = entry_script(report.request.engine, executable);
    python_worker::exchange(
        executable,
        script.as_deref(),
        Some((ctx, "--train", request)),
        TIMEOUTS,
        "neural worker",
        |message| {
            if let Message::Error { message } = message {
                bail!("Neural worker: {message}");
            }
            if let Message::Ready {
                protocol,
                engine,
                version,
                devices,
                data_techniques,
                text_predictors,
                ..
            } = message
            {
                validate_ready(protocol, engine, &version, report.request.engine)?;
                ensure!(
                    report.version.is_none() && devices.is_empty(),
                    "Unexpected neural worker handshake"
                );
                ensure!(
                    data_techniques
                        || (report.request.k_means().is_none()
                            && report.request.overfitting().is_none()),
                    "This neural worker does not support data techniques. Update the Cassandra package."
                );
                ensure!(
                    text_predictors || !text.contains(&true),
                    "This neural worker does not support text predictors. Update the Cassandra package."
                );
                report.version = Some(version);
                return Ok(true);
            }
            ensure!(
                report.version.is_some() && report.outcome.is_none(),
                "Unexpected neural worker message"
            );
            match message {
                Message::Device { device } => {
                    ensure!(
                        report.device.is_none()
                            && device.valid(report.request.engine)
                            && (report.request.device == "auto"
                                || report.request.device == device.id),
                        "Unexpected neural device"
                    );
                    progress(&Progress::Device {
                        device: device.clone(),
                    });
                    report.device = Some(device);
                }
                Message::Prepared { partitions } => {
                    validate_partitions(report, &partitions, rows)?;
                    progress(&Progress::Prepared {
                        partitions: partitions.clone(),
                    });
                    report.partitions = Some(partitions);
                }
                Message::Epoch { point } => {
                    ensure!(
                        report.partitions.is_some()
                            && !evaluating
                            && point.epoch == report.epochs.len() + 1
                            && point.epoch <= report.request.training.epochs
                            && [
                                point.train_loss,
                                point.validation_loss,
                                point.train_score,
                                point.validation_score
                            ]
                            .iter()
                            .all(|value| value.is_finite() && *value >= 0.0)
                            && (report.request.task != Task::Classification
                                || point.train_score <= 1.0 && point.validation_score <= 1.0),
                        "Invalid neural epoch metrics"
                    );
                    progress(&Progress::Epoch {
                        point: point.clone(),
                    });
                    report.epochs.push(point);
                }
                Message::Evaluating => {
                    ensure!(
                        !evaluating
                            && !report.epochs.is_empty()
                            && (report.epochs.len() == report.request.training.epochs
                                || report.request.early_stopping().is_some()),
                        "Unexpected neural evaluation"
                    );
                    evaluating = true;
                    progress(&Progress::Evaluating);
                }
                Message::Result { outcome } => {
                    ensure!(evaluating, "Unexpected neural result");
                    validate_outcome(report, &outcome, text)?;
                    let artifact =
                        regular_file(&ctx.workspace.path.join(report.request.engine.model_file()))?;
                    ensure!(
                        (1..=64 * 1024 * 1024).contains(&artifact.metadata()?.len()),
                        "The trained model has an invalid size"
                    );
                    report.outcome = Some(outcome);
                }
                Message::Progress { .. } | Message::Scored { .. } => {
                    bail!("Unexpected neural worker message")
                }
                Message::Ready { .. } | Message::Error { .. } => unreachable!("handled above"),
            }
            Ok(true)
        },
    )?;
    ensure!(
        report.outcome.is_some(),
        "The neural worker returned no training result"
    );
    Ok(())
}

fn validate_partitions(report: &Report, partitions: &Partitions, rows: u64) -> Result<()> {
    let total = [
        partitions.train_rows,
        partitions.validation_rows,
        partitions.test_rows,
        partitions.excluded_rows,
    ]
    .into_iter()
    .try_fold(0usize, usize::checked_add);
    ensure!(
        report.device.is_some()
            && report.partitions.is_none()
            && partitions.train_rows > 0
            && partitions.validation_rows > 0
            && partitions.test_rows > 0
            && total.map(|count| count as u64) == Some(rows)
            && match report.request.task {
                Task::Classification =>
                    (2..=20).contains(&partitions.labels.len())
                        && partitions.labels.iter().all(|label| label.len() <= 256)
                        && partitions.labels.iter().collect::<HashSet<_>>().len()
                            == partitions.labels.len(),
                Task::Regression => partitions.labels.is_empty(),
            },
        "Invalid neural data partitions"
    );
    Ok(())
}

pub(super) fn validate_outcome(report: &Report, outcome: &Outcome, text: &[bool]) -> Result<()> {
    let partitions = report
        .partitions
        .as_ref()
        .context("Missing neural data partitions")?;
    let classes = partitions.labels.len();
    let valid = match &outcome.evaluation {
        Evaluation::Classification {
            accuracy,
            macro_f1,
            matrix,
        } => {
            report.request.task == Task::Classification
                && (0.0..=1.0).contains(accuracy)
                && (0.0..=1.0).contains(macro_f1)
                && matrix.len() == classes
                && matrix.iter().all(|row| row.len() == classes)
                && matrix
                    .iter()
                    .flatten()
                    .copied()
                    .try_fold(0u64, u64::checked_add)
                    == Some(partitions.test_rows as u64)
        }
        Evaluation::Regression { mae, rmse, points } => {
            report.request.task == Task::Regression
                && [mae, rmse]
                    .into_iter()
                    .all(|value| value.is_finite() && *value >= 0.0)
                && points.len() == partitions.test_rows.min(500)
                && points.iter().flatten().all(|value| value.is_finite())
        }
    };
    ensure!(valid, "Invalid neural evaluation");
    let prep = &outcome.preprocessing;
    let features = report.request.predictors.len();
    ensure!(
        prep.mean.len() == features
            && prep.scale.len() == features
            && prep.mean.iter().all(|value| value.is_finite())
            && prep
                .scale
                .iter()
                .all(|value| value.is_finite() && *value > 0.0)
            && prep.target_mean.is_finite()
            && prep.target_scale.is_finite()
            && prep.target_scale > 0.0,
        "Invalid neural preprocessing"
    );
    if let Some(columns) = &prep.categories {
        ensure!(
            columns.len() == features
                && columns.iter().zip(text).all(|(values, &is_text)| {
                    values.is_some() == is_text
                        && values.as_ref().is_none_or(|values| {
                            (1..=MAX_CATEGORIES).contains(&values.len())
                                && values.iter().all(|value| value.len() <= 256)
                                && values.iter().collect::<HashSet<_>>().len() == values.len()
                        })
                }),
            "Invalid text predictor categories"
        );
    } else {
        ensure!(!text.contains(&true), "Missing text predictor categories");
    }
    let width = prep.encoded_width(features);
    ensure!(
        width <= MAX_INPUT_WIDTH,
        "Neural input exceeds {MAX_INPUT_WIDTH} columns"
    );
    let extra_features = match (report.request.k_means(), &prep.k_means) {
        (None, None) => 0,
        (Some(options), Some(fitted)) => {
            ensure!(
                options.features == fitted.features
                    && fitted.centers.len() == options.clusters
                    && fitted.centers.iter().all(|center| center.len() == width
                        && center.iter().all(|value| value.is_finite())),
                "Invalid K-means preprocessing"
            );
            options.clusters
        }
        _ => bail!("Missing or unexpected K-means preprocessing"),
    };
    match (report.request.early_stopping(), &outcome.selection) {
        (None, None) => {}
        (Some(_), Some(selection)) => {
            let best = report.epochs.iter().min_by(|a, b| {
                a.validation_loss
                    .total_cmp(&b.validation_loss)
                    .then(a.epoch.cmp(&b.epoch))
            });
            ensure!(
                best.is_some_and(|epoch| epoch.epoch == selection.best_epoch)
                    && selection.stopped_early
                        == (report.epochs.len() < report.request.training.epochs),
                "Invalid early stopping result"
            );
        }
        _ => bail!("Missing or unexpected model selection"),
    }
    let sizes: Vec<_> = std::iter::once(width + extra_features)
        .chain(report.request.hidden_layers.iter().map(|layer| layer.units))
        .chain(std::iter::once(classes.max(1)))
        .collect();
    ensure!(
        outcome.weights.len() == sizes.len() - 1
            && outcome
                .weights
                .iter()
                .zip(sizes.windows(2))
                .all(|(matrix, size)| {
                    matrix.len() == size[1].min(24)
                        && matrix.iter().all(|row| {
                            row.len() == size[0].min(24)
                                && row.iter().all(|value| value.is_finite())
                        })
                }),
        "Invalid neural layer weights"
    );
    Ok(())
}

/// Run the worker's predict mode over data.parquet in the context workspace.
/// Returns the number of rows the worker reports as scored.
pub(super) fn predict(
    executable: &Path,
    ctx: &ExecutionContext,
    report: &Report,
    labels: &[String],
    (prediction, probability): (&str, Option<&str>),
    progress: &mut impl FnMut(u64),
) -> Result<u64> {
    let outcome = report
        .outcome
        .as_ref()
        .context("This run has no trained model")?;
    let mut request = serde_json::to_vec(&serde_json::json!({
        "protocol": PROTOCOL,
        "model": {
            "engine": report.request.engine, "task": report.request.task,
            "predictors": report.request.predictors,
            "hidden_layers": report.request.hidden_layers,
            "data_options": report.request.data_options,
            "preprocessing": outcome.preprocessing, "labels": labels,
        },
        "columns": {"prediction": prediction, "probability": probability},
    }))?;
    ensure!(
        request.len() < MAX_FRAME,
        "The saved model exceeds the protocol limit"
    );
    request.push(b'\n');
    let mut ready = false;
    let mut scored = None;
    let mut last = 0;
    python_worker::exchange(
        executable,
        entry_script(report.request.engine, executable).as_deref(),
        Some((ctx, "--predict", request)),
        TIMEOUTS,
        "neural worker",
        |message| {
            match message {
                Message::Ready {
                    protocol,
                    engine,
                    version,
                    devices,
                    scoring,
                    ..
                } => {
                    validate_ready(protocol, engine, &version, report.request.engine)?;
                    ensure!(
                        !ready && devices.is_empty(),
                        "Unexpected neural worker handshake"
                    );
                    ensure!(
                        scoring,
                        "This neural worker cannot score data. Update the Cassandra package."
                    );
                    ready = true;
                }
                Message::Progress { rows } => {
                    ensure!(
                        ready && scored.is_none() && rows >= last,
                        "Invalid neural scoring progress"
                    );
                    last = rows;
                    progress(rows);
                }
                Message::Scored { rows } => {
                    ensure!(
                        ready && scored.is_none() && rows >= last,
                        "Unexpected neural scoring result"
                    );
                    scored = Some(rows);
                }
                Message::Error { message } => bail!("Neural worker: {message}"),
                _ => bail!("Unexpected neural worker message"),
            }
            Ok(true)
        },
    )?;
    scored.context("The neural worker returned no scoring result")
}
