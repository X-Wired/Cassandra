use anyhow::{Result, bail};
use log::{error, info};
use polars::prelude::*;
use std::fs;
use std::path::Path;

use crate::core::loader::load_data;
use crate::eda::stats::{compute_correlation_matrix, compute_numeric_stats, percentile};

pub fn run_all() -> Result<()> {
    info!("Running EDA test suite...");

    // Test 1: DataFrame creation and shape
    let s_a = Series::new("A".into(), &[1, 2, 3]);
    let s_b = Series::new("B".into(), &["x", "y", "z"]);
    let df_test = match DataFrame::new(3, vec![s_a.into(), s_b.into()]) {
        Ok(df) => df,
        Err(e) => {
            error!("Test failed: Unable to create test DataFrame: {}", e);
            bail!("DataFrame creation test failed");
        }
    };

    if df_test.shape() == (3, 2) {
        info!("Test passed: DataFrame shape is correct (3, 2).");
    } else {
        error!("Test failed: DataFrame shape is not as expected.");
        bail!("DataFrame shape assertion failed");
    }

    // Test 2: Descriptive stats calculation
    let s_nums = Series::new("val".into(), &[10.0, 20.0, 30.0, 40.0, 50.0]);
    let df_nums = DataFrame::new(5, vec![s_nums.into()])?;
    let col = df_nums.column("val")?;
    let stats = compute_numeric_stats(col).expect("Stats calculation should succeed");

    assert_eq!(stats.count, 5);
    assert!((stats.mean - 30.0).abs() < 1e-6, "Mean should be 30.0");
    assert!((stats.min - 10.0).abs() < 1e-6, "Min should be 10.0");
    assert!((stats.max - 50.0).abs() < 1e-6, "Max should be 50.0");
    assert!((stats.median - 30.0).abs() < 1e-6, "Median should be 30.0");
    info!("Test passed: Descriptive statistics computed accurately.");

    // Test 3: Percentiles calculation
    let sorted_vals = vec![1.0, 2.0, 3.0, 4.0, 5.0];
    let p50 = percentile(&sorted_vals, 50.0);
    assert!((p50 - 3.0).abs() < 1e-6, "50th percentile should be 3.0");
    info!("Test passed: Percentile interpolation verified.");

    // Test 4: Correlation matrix calculation
    let s_x = Series::new("x".into(), &[1.0, 2.0, 3.0, 4.0, 5.0]);
    let s_y = Series::new("y".into(), &[2.0, 4.0, 6.0, 8.0, 10.0]);
    let df_corr = DataFrame::new(5, vec![s_x.into(), s_y.into()])?;
    let (names, matrix) = compute_correlation_matrix(&df_corr).expect("Correlation should compute");
    assert_eq!(names.len(), 2);
    assert!(
        (matrix[0][1] - 1.0).abs() < 1e-4,
        "Correlation should be 1.0"
    );
    info!("Test passed: Correlation matrix verified.");

    // Test 5: CSV roundtrip loading
    let temp_csv_path = Path::new("test_dummy_dataset.csv");
    let csv_content = "name,age,score\nAlice,30,95.5\nBob,25,88.0\nCharlie,35,92.0\n";
    fs::write(temp_csv_path, csv_content)?;

    let loaded_df = load_data(temp_csv_path, None)?;
    assert_eq!(loaded_df.shape(), (3, 3));
    let _ = fs::remove_file(temp_csv_path);
    info!("Test passed: CSV loading and parsing verified.");

    info!("All EDA tests passed successfully!");
    Ok(())
}

#[test]
fn interactive_report_is_embedded_and_contains_charts() -> Result<()> {
    let df = DataFrame::new(
        3,
        vec![
            Series::new("x".into(), &[1.0f64, 2.0, 3.0]).into(),
            Series::new("y".into(), &[2.0f64, 4.0, 6.0]).into(),
        ],
    )?;
    let path = std::env::temp_dir().join(format!("cassandra_report_{}.html", std::process::id()));
    crate::eda::interactive::generate_interactive_report(&df, &path)?;
    let html = fs::read_to_string(&path)?;
    assert!(html.contains("<svg"));
    assert!(html.contains("Correlation heatmap"));
    assert!(html.contains("type=\"search\""));
    assert!(!html.contains("<script src="));
    let _ = fs::remove_file(path);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_eda_suite() {
        run_all().expect("EDA tests should succeed");
    }
}
