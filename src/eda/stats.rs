use log::info;
use polars::prelude::*;
use std::collections::HashMap;

pub use crate::core::schema::is_numeric_dtype;

/// Summary statistics for a single numerical column
#[derive(Debug, Clone)]
pub struct NumericColumnStats {
    pub name: String,
    pub count: usize,
    pub null_count: usize,
    pub non_finite_count: usize,
    pub mean: f64,
    pub std: f64,
    pub min: f64,
    pub q25: f64,
    pub median: f64,
    pub q75: f64,
    pub max: f64,
    pub skewness: f64,
    pub kurtosis: f64,
}

/// Summary statistics for a single categorical/string column
#[derive(Debug, Clone)]
pub struct CategoricalColumnStats {
    pub name: String,
    pub count: usize,
    pub unique: usize,
    pub top: String,
    pub freq: usize,
}

/// Numeric values in original row order. Non-finite values are unavailable,
/// independently of the column's actual null count.
pub fn numeric_rows(col: &Column) -> Vec<Option<f64>> {
    if !is_numeric_dtype(col.dtype()) {
        return vec![None; col.len()];
    }
    col.cast(&DataType::Float64)
        .ok()
        .and_then(|column| {
            column
                .f64()
                .ok()
                .map(|v| v.iter().map(|v| v.filter(|n| n.is_finite())).collect())
        })
        .unwrap_or_else(|| vec![None; col.len()])
}

pub fn format_metric(value: f64, precision: usize) -> String {
    if value.is_finite() {
        format!("{value:.precision$}")
    } else {
        "N/A".into()
    }
}

/// Extract finite values without changing the null policy of quality rules.
pub fn extract_numeric_values(col: &Column) -> Vec<f64> {
    numeric_rows(col).into_iter().flatten().collect()
}

/// Compute percentile (linear interpolation) on sorted f64 slice
pub fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let idx = (sorted.len() - 1) as f64 * (p / 100.0);
    let lower = idx.floor() as usize;
    let upper = idx.ceil() as usize;
    let weight = idx - lower as f64;
    if lower == upper {
        sorted[lower]
    } else {
        sorted[lower] * (1.0 - weight) + sorted[upper] * weight
    }
}

/// Compute comprehensive statistics for a numerical column
pub fn compute_numeric_stats(col: &Column) -> Option<NumericColumnStats> {
    let mut values = extract_numeric_values(col);
    if values.is_empty() {
        return None;
    }

    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = values.len();
    let sum: f64 = values.iter().sum();
    let mean = sum / n as f64;

    let variance = if n > 1 {
        values.iter().map(|&x| (x - mean).powi(2)).sum::<f64>() / (n - 1) as f64
    } else {
        f64::NAN
    };
    let std = variance.sqrt();

    let min = values[0];
    let max = values[n - 1];
    let q25 = percentile(&values, 25.0);
    let median = percentile(&values, 50.0);
    let q75 = percentile(&values, 75.0);

    // Unbiased Sample Skewness
    let n_f = n as f64;
    let skewness = if n > 2 && std > 0.0 && std.is_finite() {
        let sum3 = values
            .iter()
            .map(|&x| ((x - mean) / std).powi(3))
            .sum::<f64>();
        n_f / ((n_f - 1.0) * (n_f - 2.0)) * sum3
    } else {
        f64::NAN
    };

    // Sample Excess Kurtosis
    let kurtosis = if n > 3 && std > 0.0 && std.is_finite() {
        let sum4 = values
            .iter()
            .map(|&x| ((x - mean) / std).powi(4))
            .sum::<f64>();
        n_f * (n_f + 1.0) / ((n_f - 1.0) * (n_f - 2.0) * (n_f - 3.0)) * sum4
            - 3.0 * (n_f - 1.0).powi(2) / ((n_f - 2.0) * (n_f - 3.0))
    } else {
        f64::NAN
    };

    Some(NumericColumnStats {
        name: col.name().to_string(),
        count: n,
        null_count: col.null_count(),
        non_finite_count: col.len() - col.null_count() - n,
        mean,
        std,
        min,
        q25,
        median,
        q75,
        max,
        skewness,
        kurtosis,
    })
}

/// Compute statistics for a categorical/string column
pub fn compute_categorical_stats(col: &Column) -> Option<CategoricalColumnStats> {
    let s = col.as_materialized_series();
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut total_count = 0;

    if let Ok(ca) = s.str() {
        for opt in ca.iter() {
            if let Some(v) = opt {
                *counts.entry(v.to_string()).or_insert(0) += 1;
                total_count += 1;
            }
        }
    } else {
        for i in 0..s.len() {
            if let Ok(val) = s.get(i) {
                let v_str = val.to_string();
                if v_str != "null" && !v_str.is_empty() {
                    *counts.entry(v_str).or_insert(0) += 1;
                    total_count += 1;
                }
            }
        }
    }

    if total_count == 0 {
        return None;
    }

    let unique = counts.len();
    let mut top_item = ("".to_string(), 0);
    for (k, v) in &counts {
        if *v > top_item.1 {
            top_item = (k.clone(), *v);
        }
    }

    Some(CategoricalColumnStats {
        name: col.name().to_string(),
        count: total_count,
        unique,
        top: top_item.0,
        freq: top_item.1,
    })
}

/// Display descriptive statistics matching pandas describe(), skew(), and kurt()
pub fn descriptive_stats(df: &DataFrame) {
    info!("Calculating descriptive statistics...");

    let col_names = df.get_column_names();
    let mut num_stats = Vec::new();
    let mut cat_stats = Vec::new();

    for name in col_names {
        if let Ok(col) = df.column(name) {
            if is_numeric_dtype(col.dtype()) {
                if let Some(stat) = compute_numeric_stats(col) {
                    num_stats.push(stat);
                }
            } else if let Some(stat) = compute_categorical_stats(col) {
                cat_stats.push(stat);
            }
        }
    }

    if !num_stats.is_empty() {
        println!("\nDescriptive Statistics (Numerical):");
        println!(
            "{:<15} {:>8} {:>12} {:>12} {:>12} {:>12} {:>12} {:>12} {:>12}",
            "Column", "Count", "Mean", "Std", "Min", "25%", "50%", "75%", "Max"
        );
        println!("{}", "-".repeat(109));
        for s in &num_stats {
            println!(
                "{:<15} {:>8} {:>12.4} {:>12} {:>12.4} {:>12.4} {:>12.4} {:>12.4} {:>12.4}",
                s.name,
                s.count,
                s.mean,
                format_metric(s.std, 4),
                s.min,
                s.q25,
                s.median,
                s.q75,
                s.max
            );
        }

        println!("\nSkewness of Numerical Columns:");
        for s in &num_stats {
            println!("{:<25} {:>12}", s.name, format_metric(s.skewness, 4));
        }

        println!("\nKurtosis of Numerical Columns:");
        for s in &num_stats {
            println!("{:<25} {:>12}", s.name, format_metric(s.kurtosis, 4));
        }
    } else {
        println!("\nNo numerical columns found.");
    }

    if !cat_stats.is_empty() {
        println!("\nDescriptive Statistics (Categorical):");
        println!(
            "{:<20} {:>10} {:>10} {:<25} {:>10}",
            "Column", "Count", "Unique", "Top", "Freq"
        );
        println!("{}", "-".repeat(78));
        for s in &cat_stats {
            let display_top = if s.top.len() > 22 {
                format!("{}...", s.top.chars().take(22).collect::<String>())
            } else {
                s.top.clone()
            };
            println!(
                "{:<20} {:>10} {:>10} {:<25} {:>10}",
                s.name, s.count, s.unique, display_top, s.freq
            );
        }
    } else {
        println!("\nNo categorical columns found.");
    }
}

/// Analyze duplicate rows and display value counts for categorical columns
pub fn duplicate_and_value_counts(df: &DataFrame) {
    info!("Analyzing duplicates and categorical values...");

    let total_rows = df.height();
    let num_duplicates =
        match df.unique::<Vec<String>, String>(None, UniqueKeepStrategy::First, None) {
            Ok(unique_df) => total_rows.saturating_sub(unique_df.height()),
            Err(_) => 0,
        };
    println!("\nNumber of Duplicate Rows: {}", num_duplicates);

    let col_names = df.get_column_names();
    let mut has_categorical = false;

    for name in col_names {
        if let Ok(col) = df.column(name) {
            if !is_numeric_dtype(col.dtype()) {
                has_categorical = true;
                println!("\nValue Counts for '{}':", name);
                let s = col.as_materialized_series();
                let mut counts: HashMap<String, usize> = HashMap::new();

                if let Ok(ca) = s.str() {
                    for opt in ca.iter() {
                        let key = opt
                            .map(|v| v.to_string())
                            .unwrap_or_else(|| "<null>".to_string());
                        *counts.entry(key).or_insert(0) += 1;
                    }
                } else {
                    for i in 0..s.len() {
                        let key = match s.get(i) {
                            Ok(v) => v.to_string(),
                            Err(_) => "<null>".to_string(),
                        };
                        *counts.entry(key).or_insert(0) += 1;
                    }
                }

                let mut count_vec: Vec<(String, usize)> = counts.into_iter().collect();
                count_vec.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

                for (val, cnt) in count_vec.iter().take(15) {
                    println!("  {:<30} {:>8}", val, cnt);
                }
                if count_vec.len() > 15 {
                    println!("  ... and {} more values", count_vec.len() - 15);
                }
            }
        }
    }

    if !has_categorical {
        println!("\nNo categorical columns for value counts analysis.");
    }
}

/// Availability and row-pair counts accompany the numeric legacy matrix.
#[derive(Debug, Clone)]
pub struct CorrelationStatistics {
    pub columns: Vec<String>,
    pub values: Vec<Vec<f64>>,
    pub defined: Vec<Vec<bool>>,
    pub pair_counts: Vec<Vec<usize>>,
}

pub fn compute_correlation_details(df: &DataFrame) -> Option<CorrelationStatistics> {
    let columns = df
        .columns()
        .iter()
        .filter(|c| is_numeric_dtype(c.dtype()))
        .collect::<Vec<_>>();
    if columns.len() < 2 {
        return None;
    }
    let rows = columns.iter().map(|c| numeric_rows(c)).collect::<Vec<_>>();
    let n = columns.len();
    let mut result = CorrelationStatistics {
        columns: columns.iter().map(|c| c.name().to_string()).collect(),
        values: vec![vec![0.0; n]; n],
        defined: vec![vec![false; n]; n],
        pair_counts: vec![vec![0; n]; n],
    };
    for i in 0..n {
        for j in i..n {
            let (mut count, mut mx, mut my, mut vx, mut vy, mut cov) =
                (0usize, 0.0, 0.0, 0.0, 0.0, 0.0);
            for (x, y) in rows[i].iter().zip(&rows[j]) {
                if let (Some(x), Some(y)) = (x, y) {
                    count += 1;
                    let dx = x - mx;
                    let dy = y - my;
                    mx += dx / count as f64;
                    my += dy / count as f64;
                    vx += dx * (x - mx);
                    vy += dy * (y - my);
                    cov += dx * (y - my);
                }
            }
            let value = cov / vx.sqrt() / vy.sqrt();
            let defined = count >= 2 && vx > 0.0 && vy > 0.0 && value.is_finite();
            for (a, b) in [(i, j), (j, i)] {
                result.values[a][b] = if defined { value.clamp(-1.0, 1.0) } else { 0.0 };
                result.defined[a][b] = defined;
                result.pair_counts[a][b] = count;
            }
        }
    }
    Some(result)
}

/// Compatibility adapter: unavailable coefficients remain zero in this API.
pub fn compute_correlation_matrix(df: &DataFrame) -> Option<(Vec<String>, Vec<Vec<f64>>)> {
    compute_correlation_details(df).map(|r| (r.columns, r.values))
}

#[cfg(test)]
mod regression_tests {
    use super::*;
    #[test]
    fn correlation_keeps_original_pairs_and_marks_constants() -> anyhow::Result<()> {
        let df = df!("x" => &[Some(1.),None,Some(2.),Some(3.)], "y" => &[Some(1.),Some(3.),None,Some(2.)], "constant" => &[1.,1.,1.,1.])?;
        let r = compute_correlation_details(&df).unwrap();
        assert!((r.values[0][1] - 1.).abs() < 1e-12);
        assert_eq!(r.pair_counts[0][1], 2);
        assert!(!r.defined[2][2]);
        Ok(())
    }
    #[test]
    fn corrected_sample_moments_and_non_finite_policy() {
        let col: Column = Series::new(
            "x".into(),
            &[
                Some(1.),
                Some(2.),
                Some(3.),
                Some(4.),
                Some(f64::NAN),
                Some(f64::INFINITY),
                None,
            ],
        )
        .into();
        let r = compute_numeric_stats(&col).unwrap();
        assert!((r.kurtosis + 1.2).abs() < 1e-12);
        assert!(r.skewness.abs() < 1e-12);
        assert_eq!((r.count, r.null_count, r.non_finite_count), (4, 1, 2));
        let skew: Column = Series::new("x".into(), &[1., 1., 2.]).into();
        assert!((compute_numeric_stats(&skew).unwrap().skewness - 3f64.sqrt()).abs() < 1e-12);
        let single: Column = Series::new("x".into(), &[1.]).into();
        let r = compute_numeric_stats(&single).unwrap();
        assert!(r.std.is_nan() && r.skewness.is_nan() && r.kurtosis.is_nan());
        assert_eq!(format_metric(r.std, 3), "N/A");
    }
}
