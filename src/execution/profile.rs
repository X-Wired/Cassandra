use super::*;
use crate::app::{DataPreview, DatasetSummary};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sampling {
    pub seed: u64,
    pub sampled_rows: usize,
    pub total_rows: u64,
    pub max_rows: usize,
    pub max_bytes: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatasetProfileV2 {
    pub schema_version: u32,
    pub dataset_id: String,
    pub path: String,
    pub row_count: u64,
    pub column_count: usize,
    pub exact_columns: Vec<ExactColumnProfile>,
    /// Every field in this legacy-shaped profile describes ONLY the reservoir.
    pub sample_profile: DatasetSummary,
    pub sampling: Sampling,
    pub preview: DataPreview,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExactColumnProfile {
    pub name: String,
    pub data_type: String,
    pub non_null_count: u64,
    #[serde(default)]
    pub finite_count: u64,
    #[serde(default)]
    pub non_finite_count: u64,
    pub null_count: u64,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub mean: Option<f64>,
    pub std: Option<f64>,
}
#[derive(Default)]
struct Accumulator {
    count: u64,
    nulls: u64,
    non_finite: u64,
    mean: f64,
    m2: f64,
    min: f64,
    max: f64,
}
impl Accumulator {
    fn value(&mut self, v: f64) {
        self.count += 1;
        let delta = v - self.mean;
        self.mean += delta / self.count as f64;
        self.m2 += delta * (v - self.mean);
        if self.count == 1 {
            self.min = v;
            self.max = v;
        } else {
            self.min = self.min.min(v);
            self.max = self.max.max(v);
        }
    }
}
struct ProfileState {
    columns: Vec<Accumulator>,
    sample: Vec<polars::frame::row::Row<'static>>,
    retained_bytes: usize,
    seen: u64,
    random: u64,
}
fn random(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9e3779b97f4a7c15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
    z ^ (z >> 31)
}
fn row_bytes(row: &polars::frame::row::Row<'_>) -> usize {
    fn value_bytes(value: &AnyValue<'_>) -> usize {
        match value {
            AnyValue::String(s) => s.len().saturating_add(32),
            AnyValue::StringOwned(s) => s.len().saturating_add(32),
            AnyValue::Binary(b) => b.len().saturating_add(32),
            AnyValue::BinaryOwned(b) => b.len().saturating_add(32),
            AnyValue::List(series) | AnyValue::Array(series, _) => {
                series.estimated_size().saturating_add(64)
            }
            AnyValue::Struct(_, array, _) => {
                polars_arrow::compute::aggregate::estimated_bytes_size(*array).saturating_add(64)
            }
            AnyValue::StructOwned(fields) => fields.0.iter().fold(64usize, |bytes, field| {
                bytes.saturating_add(value_bytes(field))
            }),
            _ => 64,
        }
    }
    row.0.iter().fold(0usize, |bytes, value| {
        bytes.saturating_add(value_bytes(value))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retained_nested_payloads_are_included_in_the_sample_budget() {
        let values = Series::new("values".into(), vec![1i64; 4096]);
        let row = polars::frame::row::Row(vec![AnyValue::List(values)]);
        assert!(row_bytes(&row) >= 4096 * 8);
        let row = polars::frame::row::Row(vec![AnyValue::StructOwned(Box::new((
            vec![AnyValue::StringOwned("x".repeat(4096).into())],
            vec![Field::new("text".into(), DataType::String)],
        )))]);
        assert!(row_bytes(&row) > 4096);
    }
}

pub fn profile(
    plan: LazyFrame,
    id: &str,
    path: &str,
    preview: DataPreview,
    ctx: &ExecutionContext,
) -> Result<DatasetProfileV2> {
    profile_with_sample(plan, id, path, preview, ctx).map(|p| p.0)
}
pub fn profile_with_sample(
    plan: LazyFrame,
    id: &str,
    path: &str,
    preview: DataPreview,
    ctx: &ExecutionContext,
) -> Result<(DatasetProfileV2, DataFrame)> {
    let mut schema_plan = plan.clone();
    let schema = schema_plan.collect_schema()?;
    let initial = ProfileState {
        columns: (0..schema.len()).map(|_| Accumulator::default()).collect(),
        sample: vec![],
        retained_bytes: 0,
        seen: 0,
        random: 42,
    };
    let state = fold_batches(plan, ctx, initial, |s, df| {
        for (i, column) in df.columns().iter().enumerate() {
            s.columns[i].nulls += column.null_count() as u64;
            if crate::core::schema::is_numeric_dtype(column.dtype()) {
                let cast = column.cast(&DataType::Float64)?;
                for value in cast.f64()?.iter().flatten() {
                    if value.is_finite() {
                        s.columns[i].value(value);
                    } else {
                        s.columns[i].non_finite += 1;
                    }
                }
            } else {
                s.columns[i].count += (column.len() - column.null_count()) as u64;
            }
        }
        for i in 0..df.height() {
            s.seen += 1;
            let slot = if s.sample.len() < 50_000 {
                Some(s.sample.len())
            } else {
                let candidate = random(&mut s.random) % s.seen;
                if candidate < 50_000 {
                    Some(candidate as usize)
                } else {
                    None
                }
            };
            if let Some(slot) = slot {
                let row = polars::frame::row::Row(
                    df.get_row(i)?
                        .0
                        .into_iter()
                        .map(AnyValue::into_static)
                        .collect(),
                );
                let bytes = row_bytes(&row);
                if slot == s.sample.len() {
                    if s.retained_bytes + bytes <= 64 * 1024 * 1024 {
                        s.retained_bytes += bytes;
                        s.sample.push(row);
                    } else if !s.sample.is_empty() {
                        let candidate = (random(&mut s.random) % s.seen) as usize;
                        if candidate < s.sample.len() {
                            let old = row_bytes(&s.sample[candidate]);
                            if s.retained_bytes - old + bytes <= 64 * 1024 * 1024 {
                                s.retained_bytes = s.retained_bytes - old + bytes;
                                s.sample[candidate] = row;
                            }
                        }
                    }
                } else {
                    let old = row_bytes(&s.sample[slot]);
                    if s.retained_bytes - old + bytes <= 64 * 1024 * 1024 {
                        s.retained_bytes = s.retained_bytes - old + bytes;
                        s.sample[slot] = row;
                    }
                }
            }
        }
        Ok(())
    })?;
    let sample = DataFrame::from_rows_and_schema(&state.sample, &schema)?;
    let sample_profile =
        crate::app::summarize_frame(id, format!("{path} [sample only]"), &sample, 100)?;
    let exact_columns = schema
        .iter()
        .zip(state.columns)
        .map(|((name, dtype), a)| {
            let numeric = crate::core::schema::is_numeric_dtype(dtype) && a.count > 0;
            ExactColumnProfile {
                name: name.to_string(),
                data_type: format!("{dtype:?}"),
                non_null_count: a.count + a.non_finite,
                finite_count: if crate::core::schema::is_numeric_dtype(dtype) {
                    a.count
                } else {
                    0
                },
                non_finite_count: a.non_finite,
                null_count: a.nulls,
                min: numeric.then_some(a.min),
                max: numeric.then_some(a.max),
                mean: numeric.then_some(a.mean),
                std: (numeric && a.count > 1).then_some(if a.count > 1 {
                    (a.m2 / (a.count - 1) as f64).sqrt()
                } else {
                    0.0
                }),
            }
        })
        .collect();
    Ok((
        DatasetProfileV2 {
            schema_version: 2,
            dataset_id: id.to_owned(),
            path: path.to_owned(),
            row_count: state.seen,
            column_count: schema.len(),
            exact_columns,
            sampling: Sampling {
                seed: 42,
                sampled_rows: sample.height(),
                total_rows: state.seen,
                max_rows: 50_000,
                max_bytes: 64 * 1024 * 1024,
            },
            sample_profile,
            preview,
        },
        sample,
    ))
}
