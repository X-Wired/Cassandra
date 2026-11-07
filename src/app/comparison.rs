pub use super::exploration::{DensityGrid, PlotDensity, PlotDensityRequest};
use super::*;
use crate::{
    app::v2::{WorkflowPayloadV2, WorkflowRequestV2, WorkflowV2},
    execution::{
        ExecutionOptions,
        profile::{DatasetProfileV2, Sampling},
    },
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogExplorationRequest {
    pub sources: Vec<super::projects::CatalogEntry>,
    #[serde(default)]
    pub options: ExecutionOptions,
    #[serde(default)]
    pub coverage: PlotCoverage,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlotCoverage {
    #[default]
    Sample,
    Full,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogDataset {
    pub source_id: String,
    pub alias: String,
    pub path: PathBuf,
    pub row_count: u64,
    pub column_count: usize,
    pub exact_columns: Vec<crate::execution::profile::ExactColumnProfile>,
    pub columns: Vec<ColumnProfile>,
    pub correlation: Option<CorrelationProfile>,
    pub pairplot: Option<ScatterMatrixProfile>,
    pub sampling: Sampling,
    pub coverage: PlotCoverage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogFailure {
    pub source_id: String,
    pub alias: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogExploration {
    pub datasets: Vec<CatalogDataset>,
    pub failures: Vec<CatalogFailure>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ComparisonInput {
    Source {
        path: PathBuf,
        #[serde(default)]
        read_options: crate::core::source_options::SourceReadOptions,
    },
    SavedRun {
        project: PathBuf,
        run_id: String,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComparisonRequest {
    pub left: ComparisonInput,
    pub right: ComparisonInput,
    #[serde(default)]
    pub options: ExecutionOptions,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NumericComparison {
    pub ks_distance: Option<f64>,
    pub edges: Vec<f64>,
    pub left_counts: Vec<usize>,
    pub right_counts: Vec<usize>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryComparison {
    pub categories: Vec<String>,
    pub left_counts: Vec<usize>,
    pub right_counts: Vec<usize>,
    pub other_index: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnComparison {
    pub name: String,
    pub left: Option<crate::execution::profile::ExactColumnProfile>,
    pub right: Option<crate::execution::profile::ExactColumnProfile>,
    pub sampled_left_unique: Option<usize>,
    pub sampled_right_unique: Option<usize>,
    pub numeric: Option<NumericComparison>,
    pub categorical: Option<CategoryComparison>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComparisonReport {
    pub schema_version: u32,
    pub left_source: ComparisonInput,
    pub right_source: ComparisonInput,
    pub left_rows: u64,
    pub right_rows: u64,
    pub schema_drift: crate::core::schema::SchemaDriftReport,
    pub columns: Vec<ColumnComparison>,
    pub left_sampling: Sampling,
    pub right_sampling: Sampling,
    pub warnings: Vec<String>,
}

fn ks(left: &[f64], right: &[f64]) -> Option<f64> {
    if left.is_empty() || right.is_empty() {
        return None;
    }
    let (mut i, mut j, mut distance) = (0, 0, 0f64);
    while i < left.len() || j < right.len() {
        let x = match (left.get(i), right.get(j)) {
            (Some(a), Some(b)) => a.min(*b),
            (Some(a), None) => *a,
            (None, Some(b)) => *b,
            _ => break,
        };
        while i < left.len() && left[i] <= x {
            i += 1;
        }
        while j < right.len() && right[j] <= x {
            j += 1;
        }
        distance =
            distance.max((i as f64 / left.len() as f64 - j as f64 / right.len() as f64).abs());
    }
    Some(distance)
}

impl CassandraApp {
    /// Profile sources sequentially, retaining only bounded plot data and no live sessions.
    pub fn explore_catalog(
        &self,
        request: CatalogExplorationRequest,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<CatalogExploration> {
        request.options.validate()?;
        if request.sources.is_empty() {
            bail!("Add datasets before comparing the catalog");
        }
        let mut identifiers = BTreeSet::new();
        let mut aliases = BTreeSet::new();
        for source in &request.sources {
            if source.id.is_empty()
                || source.alias.trim().is_empty()
                || !identifiers.insert(&source.id)
                || !aliases.insert(source.alias.to_lowercase())
            {
                bail!("Catalog sources must have unique identifiers and aliases");
            }
            source.read_options.validate()?;
        }
        let mut result = CatalogExploration {
            datasets: vec![],
            failures: vec![],
        };
        for source in request.sources {
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            let loaded = (|| -> Result<DatasetProfileV2> {
                let actual = crate::execution::SourceFingerprint::read(&source.path)?;
                if source
                    .fingerprint
                    .as_ref()
                    .is_some_and(|expected| expected != &actual)
                {
                    bail!("Source changed. Refresh or locate it before comparing all datasets.");
                }
                let mut options = request.options.clone();
                options.row_limit = None;
                options
                    .source_options
                    .insert(source.path.clone(), source.read_options.clone());
                let response = self.run_workflow_v2(
                    WorkflowRequestV2 {
                        options: options.clone(),
                        workflow: WorkflowV2::OpenDataset {
                            path: source.path.clone(),
                        },
                    },
                    cancel.clone(),
                )?;
                let mut profile = match response.result {
                    Some(WorkflowPayloadV2::Profile { profile }) => *profile,
                    _ => bail!(
                        "{}",
                        response
                            .run
                            .error
                            .map(|error| error.message)
                            .unwrap_or_else(|| "Profiling failed".into())
                    ),
                };
                let full = if request.coverage == PlotCoverage::Full {
                    self.full_plot_profile(&mut profile, options, cancel.clone())
                } else {
                    Ok(())
                };
                let closed = self.close_dataset(&profile.dataset_id);
                full?;
                closed?;
                Ok(profile)
            })();
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            match loaded {
                Ok(profile) => result.datasets.push(CatalogDataset {
                    source_id: source.id,
                    alias: source.alias,
                    path: source.path,
                    row_count: profile.row_count,
                    column_count: profile.column_count,
                    exact_columns: profile.exact_columns,
                    columns: profile.sample_profile.columns,
                    correlation: profile.sample_profile.correlation,
                    pairplot: profile.sample_profile.pairplot,
                    sampling: profile.sampling,
                    coverage: request.coverage,
                }),
                Err(error) => result.failures.push(CatalogFailure {
                    source_id: source.id,
                    alias: source.alias,
                    message: format!("{error:#}"),
                }),
            }
        }
        Ok(result)
    }

    pub(super) fn session_sample(&self, id: &str) -> Result<DataFrame> {
        let session = self
            .disk_frames
            .lock()
            .map_err(|_| anyhow!("Dataset store unavailable"))?
            .get(id)
            .cloned()
            .context("Profile session not found")?;
        crate::core::loader::load_data(
            session
                .sample_path
                .as_ref()
                .context("Session has no profile sample")?,
            None,
        )
    }
    fn comparison_input(
        &self,
        input: ComparisonInput,
        options: &ExecutionOptions,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<(DatasetProfileV2, DataFrame)> {
        match input {
            ComparisonInput::SavedRun { project, run_id } => {
                self.load_saved_profile(&project, &run_id)
            }
            ComparisonInput::Source { path, read_options } => {
                let mut options = options.clone();
                options.row_limit = None;
                options.source_options.insert(path.clone(), read_options);
                let response = self.run_workflow_v2(
                    WorkflowRequestV2 {
                        options,
                        workflow: WorkflowV2::OpenDataset { path },
                    },
                    cancel,
                )?;
                match response.result {
                    Some(WorkflowPayloadV2::Profile { profile }) => {
                        let sample = self.session_sample(&profile.dataset_id);
                        self.close_dataset(&profile.dataset_id)?;
                        Ok((*profile, sample?))
                    }
                    _ => bail!(
                        "{}",
                        response
                            .run
                            .error
                            .map(|e| e.message)
                            .unwrap_or_else(|| "Profiling failed".into())
                    ),
                }
            }
        }
    }
    pub fn compare_datasets(
        &self,
        request: ComparisonRequest,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<ComparisonReport> {
        let left_source = request.left.clone();
        let right_source = request.right.clone();
        let (left, lf) = self.comparison_input(request.left, &request.options, cancel.clone())?;
        check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
        let (right, rf) = self.comparison_input(request.right, &request.options, cancel.clone())?;
        let names = left
            .exact_columns
            .iter()
            .chain(&right.exact_columns)
            .map(|c| c.name.clone())
            .collect::<BTreeSet<_>>();
        let mut columns = vec![];
        for name in names {
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            let l = left.exact_columns.iter().find(|c| c.name == name).cloned();
            let r = right.exact_columns.iter().find(|c| c.name == name).cloned();
            let mut column = ColumnComparison {
                name: name.clone(),
                left: l,
                right: r,
                sampled_left_unique: None,
                sampled_right_unique: None,
                numeric: None,
                categorical: None,
            };
            if let (Ok(a), Ok(b)) = (lf.column(&name), rf.column(&name)) {
                column.sampled_left_unique = Some(a.n_unique()?);
                column.sampled_right_unique = Some(b.n_unique()?);
                if is_numeric_dtype(a.dtype()) && is_numeric_dtype(b.dtype()) {
                    let mut x = crate::eda::stats::extract_numeric_values(a);
                    let mut y = crate::eda::stats::extract_numeric_values(b);
                    x.sort_by(f64::total_cmp);
                    y.sort_by(f64::total_cmp);
                    let min = x
                        .first()
                        .into_iter()
                        .chain(y.first())
                        .copied()
                        .reduce(f64::min);
                    let max = x
                        .last()
                        .into_iter()
                        .chain(y.last())
                        .copied()
                        .reduce(f64::max);
                    let mut numeric = NumericComparison {
                        ks_distance: ks(&x, &y),
                        edges: vec![],
                        left_counts: vec![],
                        right_counts: vec![],
                    };
                    if let (Some(lo), Some(hi)) = (min, max) {
                        let bins = if lo == hi { 1 } else { 20 };
                        numeric.edges = (0..=bins)
                            .map(|i| {
                                lo * (1.0 - i as f64 / bins as f64) + hi * (i as f64 / bins as f64)
                            })
                            .collect();
                        let histogram = |values: &[f64]| {
                            let mut counts = vec![0; bins];
                            for v in values {
                                let i = if hi == lo {
                                    0
                                } else {
                                    (((v - lo) / (hi - lo) * bins as f64) as usize).min(bins - 1)
                                };
                                counts[i] += 1;
                            }
                            counts
                        };
                        numeric.left_counts = histogram(&x);
                        numeric.right_counts = histogram(&y);
                    }
                    column.numeric = Some(numeric);
                } else if a.dtype() == b.dtype() {
                    let frequencies = |c: &Column| -> Result<BTreeMap<String, usize>> {
                        let s = c.cast(&DataType::String)?;
                        let mut counts = BTreeMap::new();
                        for v in s.str()?.iter().flatten() {
                            *counts.entry(v.to_owned()).or_default() += 1;
                        }
                        Ok(counts)
                    };
                    let x = frequencies(a)?;
                    let y = frequencies(b)?;
                    let top = |m: &BTreeMap<String, usize>| {
                        let mut v = m.iter().collect::<Vec<_>>();
                        v.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0)));
                        v.into_iter()
                            .take(20)
                            .map(|(k, _)| k.clone())
                            .collect::<Vec<_>>()
                    };
                    let mut names = top(&x)
                        .into_iter()
                        .chain(top(&y))
                        .collect::<BTreeSet<_>>()
                        .into_iter()
                        .collect::<Vec<_>>();
                    let counts = |m: &BTreeMap<String, usize>| {
                        let mut v = names
                            .iter()
                            .map(|n| m.get(n).copied().unwrap_or(0))
                            .collect::<Vec<_>>();
                        v.push(m.values().sum::<usize>() - v.iter().sum::<usize>());
                        v
                    };
                    let lc = counts(&x);
                    let rc = counts(&y);
                    let other_index = names.len();
                    names.push("Other".into());
                    column.categorical = Some(CategoryComparison {
                        categories: names,
                        left_counts: lc,
                        right_counts: rc,
                        other_index,
                    });
                }
            }
            columns.push(column);
        }
        Ok(ComparisonReport {
            schema_version:1,left_source,right_source, left_rows:left.row_count,right_rows:right.row_count,
            schema_drift:crate::core::schema::SchemaDriftTracker::compare(lf.schema(),rf.schema()),columns,
            left_sampling:left.sampling,right_sampling:right.sampling,
            warnings:vec!["Counts and full-data numeric aggregates are exact; distributions, KS distance and cardinality describe bounded samples. No significance threshold is applied. Byte-based sample admission can affect very wide rows.".into()] })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ks_uses_ties_and_empty_samples() {
        assert_eq!(ks(&[1., 1., 2.], &[1., 1., 2.]), Some(0.));
        assert_eq!(ks(&[1., 2.], &[3., 4.]), Some(1.));
        assert_eq!(ks(&[], &[1.]), None);
    }
}
