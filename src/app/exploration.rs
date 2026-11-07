use super::*;
use crate::execution::profile::DatasetProfileV2;
use crate::execution::{ExecutionContext, ExecutionOptions, external, fold_batches};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Default)]
struct PairMoments {
    count: usize,
    x: f64,
    y: f64,
    xx: f64,
    yy: f64,
    xy: f64,
}
impl PairMoments {
    fn add(&mut self, x: f64, y: f64) {
        self.count += 1;
        let n = self.count as f64;
        let dx = x - self.x;
        let dy = y - self.y;
        self.x += dx / n;
        self.y += dy / n;
        self.xx += dx * (x - self.x);
        self.yy += dy * (y - self.y);
        self.xy += dx * (y - self.y);
    }
    fn correlation(&self) -> Option<f64> {
        if self.count < 2 || self.xx <= 0. || self.yy <= 0. {
            return None;
        }
        let value = self.xy / self.xx.sqrt() / self.yy.sqrt();
        value.is_finite().then(|| value.clamp(-1., 1.))
    }
}
pub(super) fn bounds(low: Option<f64>, high: Option<f64>) -> (f64, f64) {
    let low = low.unwrap_or(0.);
    let high = high.unwrap_or(1.);
    if low == high {
        let pad = low.abs() * 0.05;
        let pad = if pad > 0. { pad } else { 1. };
        ((low - pad).max(f64::MIN), (high + pad).min(f64::MAX))
    } else {
        (low, high)
    }
}
pub(super) fn bin(value: f64, low: f64, high: f64, bins: usize) -> usize {
    let fraction = if (high - low).is_finite() {
        (value - low) / (high - low)
    } else {
        (value * 0.5 - low * 0.5) / (high * 0.5 - low * 0.5)
    };
    ((fraction * bins as f64).floor().max(0.) as usize).min(bins - 1)
}
pub(super) fn edge(low: f64, high: f64, fraction: f64) -> f64 {
    low * (1. - fraction) + high * fraction
}

impl CassandraApp {
    pub(super) fn full_plot_profile(
        &self,
        profile: &mut DatasetProfileV2,
        options: ExecutionOptions,
        cancel: Arc<AtomicBool>,
    ) -> Result<()> {
        let session = self
            .disk_frames
            .lock()
            .map_err(|_| anyhow!("Dataset store unavailable"))?
            .get(&profile.dataset_id)
            .cloned()
            .context("Profile session not found")?;
        let plan = crate::core::loader::scan_file(&session.path, None)?;
        let ctx = ExecutionContext::new(options, cancel)?;
        let schema = plan.clone().collect_schema()?;
        let numeric = profile
            .exact_columns
            .iter()
            .filter(|column| {
                schema
                    .get(&column.name)
                    .is_some_and(crate::core::schema::is_numeric_dtype)
            })
            .collect::<Vec<_>>();
        let ranges = numeric
            .iter()
            .map(|column| bounds(column.min, column.max))
            .collect::<Vec<_>>();
        let width = numeric.len().min(32);
        let expressions = numeric
            .iter()
            .map(|column| col(&column.name).cast(DataType::Float64))
            .collect::<Vec<_>>();
        let initial = (
            vec![vec![0usize; 32]; numeric.len()],
            vec![PairMoments::default(); width * width],
        );
        let batch_ranges = ranges.clone();
        let (histograms, pairs) = if numeric.is_empty() {
            initial
        } else {
            fold_batches(
                plan.clone().select(expressions),
                &ctx,
                initial,
                move |state, frame| {
                    let columns = frame
                        .columns()
                        .iter()
                        .map(|column| column.f64())
                        .collect::<PolarsResult<Vec<_>>>()?;
                    for (index, column) in columns.iter().enumerate() {
                        for value in column.iter().flatten().filter(|value| value.is_finite()) {
                            state.0[index]
                                [bin(value, batch_ranges[index].0, batch_ranges[index].1, 32)] += 1;
                        }
                    }
                    let mut values = vec![None; width];
                    for row in 0..frame.height() {
                        for index in 0..width {
                            values[index] =
                                columns[index].get(row).filter(|value| value.is_finite());
                        }
                        for (x, a) in values.iter().enumerate() {
                            if let Some(a) = a {
                                for (y, b) in values.iter().enumerate().skip(x) {
                                    if let Some(b) = b {
                                        state.1[x * width + y].add(*a, *b);
                                    }
                                }
                            }
                        }
                    }
                    Ok(())
                },
            )?
        };
        for (index, column) in profile.sample_profile.columns.iter_mut().enumerate() {
            ctx.check()?;
            let exact = &profile.exact_columns[index];
            column.null_count = usize::try_from(exact.null_count)?;
            column.null_percent = if profile.row_count > 0 {
                exact.null_count as f64 / profile.row_count as f64 * 100.
            } else {
                0.
            };
            column.non_finite_count = usize::try_from(exact.non_finite_count)?;
            column.mean = exact.mean;
            column.std = exact.std;
            column.min = exact.min;
            column.max = exact.max;
            column.skewness = None;
            column.kurtosis = None;
            let (unique, counts) = external::top_frequencies(plan.clone(), &column.name, 10, &ctx)?;
            column.unique_count = Some(unique);
            column.top_value = counts.first().map(|value| value.0.clone());
            column.top_frequency = counts.first().map(|value| value.1);
            column.value_counts = counts
                .into_iter()
                .map(|(value, count)| ValueFrequency { value, count })
                .collect();
            if let Some(position) = numeric.iter().position(|value| value.name == column.name) {
                column.count = Some(usize::try_from(exact.finite_count)?);
                let quantiles = external::numeric_quantiles(
                    plan.clone()
                        .filter(col(&column.name).cast(DataType::Float64).is_finite()),
                    &column.name,
                    &[0.25, 0.5, 0.75],
                    &ctx,
                )?;
                column.q25 = quantiles[0];
                column.median = quantiles[1];
                column.q75 = quantiles[2];
                let (low, high) = ranges[position];
                column.histogram = Some(HistogramProfile {
                    edges: (0..=32)
                        .map(|index| edge(low, high, index as f64 / 32.))
                        .collect(),
                    counts: histograms[position].clone(),
                });
            } else {
                column.count = Some(usize::try_from(exact.non_null_count)?);
                column.histogram = None;
                column.q25 = None;
                column.median = None;
                column.q75 = None;
            }
        }
        profile.sample_profile.correlation = if width < 2 {
            None
        } else {
            let lookup = |x: usize, y: usize| &pairs[x.min(y) * width + x.max(y)];
            Some(CorrelationProfile {
                columns: numeric
                    .iter()
                    .take(width)
                    .map(|column| column.name.clone())
                    .collect(),
                values: (0..width)
                    .map(|x| {
                        (0..width)
                            .map(|y| lookup(x, y).correlation().unwrap_or(0.))
                            .collect()
                    })
                    .collect(),
                defined: (0..width)
                    .map(|x| {
                        (0..width)
                            .map(|y| lookup(x, y).correlation().is_some())
                            .collect()
                    })
                    .collect(),
                pair_counts: (0..width)
                    .map(|x| (0..width).map(|y| lookup(x, y).count).collect())
                    .collect(),
            })
        };
        profile.sample_profile.pairplot = None;
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotDensityRequest {
    pub sources: Vec<super::projects::CatalogEntry>,
    pub x: String,
    pub y: String,
    #[serde(default)]
    pub options: ExecutionOptions,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DensityGrid {
    pub source_id: String,
    pub alias: String,
    pub x_edges: Vec<f64>,
    pub y_edges: Vec<f64>,
    pub counts: Vec<Vec<u64>>,
    pub paired_rows: u64,
    pub total_rows: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotDensity {
    pub x: String,
    pub y: String,
    pub grids: Vec<DensityGrid>,
    pub failures: Vec<super::comparison::CatalogFailure>,
}

impl CassandraApp {
    pub fn full_plot_density(
        &self,
        request: PlotDensityRequest,
        cancel: Arc<AtomicBool>,
    ) -> Result<PlotDensity> {
        request.options.validate()?;
        if request.sources.is_empty() || request.x.is_empty() || request.y.is_empty() {
            bail!("Choose datasets and two numeric features");
        }
        let mut result = PlotDensity {
            x: request.x.clone(),
            y: request.y.clone(),
            grids: vec![],
            failures: vec![],
        };
        for source in request.sources {
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            let grid = (|| -> Result<DensityGrid> {
                let actual = crate::execution::SourceFingerprint::read(&source.path)?;
                if source
                    .fingerprint
                    .as_ref()
                    .is_some_and(|expected| expected != &actual)
                {
                    bail!("Source changed. Refresh it before plotting full data.");
                }
                let mut options = request.options.clone();
                options.row_limit = None;
                options.source_snapshots.clear();
                options
                    .source_options
                    .insert(source.path.clone(), source.read_options.clone());
                let ctx = ExecutionContext::new(options, cancel.clone())?;
                let plan = crate::execution::source::prepare(&source.path, &ctx)?;
                let schema = plan.clone().collect_schema()?;
                for name in [&request.x, &request.y] {
                    if !schema
                        .get(name)
                        .is_some_and(crate::core::schema::is_numeric_dtype)
                    {
                        bail!("Numeric feature {name} is unavailable");
                    }
                }
                let selected = plan.select([
                    col(&request.x).cast(DataType::Float64).alias("__x"),
                    col(&request.y).cast(DataType::Float64).alias("__y"),
                ]);
                let extrema = fold_batches(
                    selected.clone(),
                    &ctx,
                    (
                        f64::INFINITY,
                        f64::NEG_INFINITY,
                        f64::INFINITY,
                        f64::NEG_INFINITY,
                        0u64,
                    ),
                    |state, frame| {
                        state.4 += frame.height() as u64;
                        for (x, y) in frame
                            .column("__x")?
                            .f64()?
                            .iter()
                            .zip(frame.column("__y")?.f64()?.iter())
                        {
                            if let (Some(x), Some(y)) = (x, y)
                                && x.is_finite()
                                && y.is_finite()
                            {
                                state.0 = state.0.min(x);
                                state.1 = state.1.max(x);
                                state.2 = state.2.min(y);
                                state.3 = state.3.max(y);
                            }
                        }
                        Ok(())
                    },
                )?;
                let (xmin, xmax) = if extrema.0.is_finite() {
                    bounds(Some(extrema.0), Some(extrema.1))
                } else {
                    (0., 1.)
                };
                let (ymin, ymax) = if extrema.2.is_finite() {
                    bounds(Some(extrema.2), Some(extrema.3))
                } else {
                    (0., 1.)
                };
                let (counts, paired_rows) = fold_batches(
                    selected,
                    &ctx,
                    (vec![vec![0u64; 40]; 40], 0u64),
                    move |state, frame| {
                        for (x, y) in frame
                            .column("__x")?
                            .f64()?
                            .iter()
                            .zip(frame.column("__y")?.f64()?.iter())
                        {
                            if let (Some(x), Some(y)) = (x, y)
                                && x.is_finite()
                                && y.is_finite()
                            {
                                state.0[bin(y, ymin, ymax, 40)][bin(x, xmin, xmax, 40)] += 1;
                                state.1 += 1;
                            }
                        }
                        Ok(())
                    },
                )?;
                actual.verify()?;
                Ok(DensityGrid {
                    source_id: source.id.clone(),
                    alias: source.alias.clone(),
                    x_edges: (0..=40)
                        .map(|index| edge(xmin, xmax, index as f64 / 40.))
                        .collect(),
                    y_edges: (0..=40)
                        .map(|index| edge(ymin, ymax, index as f64 / 40.))
                        .collect(),
                    counts,
                    paired_rows,
                    total_rows: extrema.4,
                })
            })();
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            match grid {
                Ok(grid) => result.grids.push(grid),
                Err(error) => result.failures.push(super::comparison::CatalogFailure {
                    source_id: source.id,
                    alias: source.alias,
                    message: format!("{error:#}"),
                }),
            }
        }
        Ok(result)
    }
}
