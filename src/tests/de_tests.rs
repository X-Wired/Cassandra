use anyhow::Result;
use log::info;
use polars::prelude::*;
use std::fs;
use std::path::Path;

use crate::core::formats::FileFormat;
use crate::core::loader::{load_data, scan_file};
use crate::core::schema::SchemaDriftTracker;
use crate::engine::quality::{QualityEngine, QualityRule};
use crate::engine::sink::SinkEngine;
use crate::engine::sql::SqlEngine;

pub fn run_all() -> Result<()> {
    info!("Running Data Engineering test suite...");

    // Test 1: Format Detection
    assert_eq!(
        FileFormat::detect(Path::new("test.csv")),
        Some(FileFormat::Csv)
    );
    assert_eq!(
        FileFormat::detect(Path::new("test.parquet")),
        Some(FileFormat::Parquet)
    );
    assert_eq!(
        FileFormat::detect(Path::new("test.arrow")),
        Some(FileFormat::Ipc)
    );
    assert_eq!(
        FileFormat::detect(Path::new("test.ipc")),
        Some(FileFormat::Ipc)
    );
    assert_eq!(
        FileFormat::detect(Path::new("test.json")),
        Some(FileFormat::Json)
    );
    assert_eq!(
        FileFormat::detect(Path::new("test.xlsx")),
        Some(FileFormat::Excel)
    );
    info!("Test passed: Multi-format detection verified.");

    // Test 2: Parquet write and lazy scan
    let temp_parquet = Path::new("temp_test_data.parquet");
    let s_id = Series::new("id".into(), &[1i64, 2, 3]);
    let s_val = Series::new("val".into(), &[10.5f64, 20.5, 30.5]);
    let mut df_sample = DataFrame::new(3, vec![s_id.into(), s_val.into()])?;

    SinkEngine::write_parquet(&mut df_sample, temp_parquet)?;
    let lf_parquet = scan_file(temp_parquet, None)?;
    let df_parquet = lf_parquet.collect()?;
    assert_eq!(df_parquet.shape(), (3, 2));

    let loaded_parquet = load_data(temp_parquet, None)?;
    assert_eq!(loaded_parquet.shape(), (3, 2));
    let _ = fs::remove_file(temp_parquet);
    info!("Test passed: Parquet lazy scan and roundtrip verified.");

    // Test 3: Arrow IPC write and lazy scan
    let temp_ipc = Path::new("temp_test_data.arrow");
    let mut df_sample_ipc = df_sample.clone();
    SinkEngine::write_ipc(&mut df_sample_ipc, temp_ipc)?;
    let lf_ipc = scan_file(temp_ipc, None)?;
    let df_ipc = lf_ipc.collect()?;
    assert_eq!(df_ipc.shape(), (3, 2));
    let _ = fs::remove_file(temp_ipc);
    info!("Test passed: Arrow IPC lazy scan and roundtrip verified.");

    // Test 4: Schema Drift Detection
    let schema_expected = df_sample.schema();
    let s_extra = Series::new("extra".into(), &["a", "b", "c"]);
    let df_drifted = DataFrame::new(
        3,
        vec![
            df_sample.column("id")?.clone(),
            df_sample.column("val")?.clone(),
            s_extra.into(),
        ],
    )?;
    let report = SchemaDriftTracker::compare(&schema_expected, &df_drifted.schema());
    assert!(report.is_drifted);
    assert_eq!(report.unexpected_columns, vec!["extra".to_string()]);
    info!("Test passed: Schema drift tracker verified.");

    // Test 5: In-Memory SQL Execution
    let mut sql_engine = SqlEngine::new();
    sql_engine.register_table("items", df_sample.clone());
    let sql_res = sql_engine.execute("SELECT id, val * 2 AS doubled FROM items WHERE id > 1")?;
    assert_eq!(sql_res.height(), 2);
    info!("Test passed: SQLContext execution verified.");

    // Test 6: Quality Rules Engine
    let rules = vec![
        QualityRule::NotNull {
            column: "id".to_string(),
        },
        QualityRule::Unique {
            column: "id".to_string(),
        },
        QualityRule::Range {
            column: "val".to_string(),
            min: Some(0.0),
            max: Some(100.0),
        },
    ];
    let q_report = QualityEngine::verify(&df_sample, &rules)?;
    assert!(q_report.all_passed);
    assert_eq!(q_report.passed_rules, 3);
    info!("Test passed: Quality rules contract verification verified.");

    info!("All Data Engineering tests passed successfully!");
    Ok(())
}

#[test]
fn contract_yaml_json_and_schema_drift() -> Result<()> {
    use crate::engine::quality::Contract;
    let df = DataFrame::new(
        3,
        vec![
            Series::new("id".into(), &[1i64, 2, 3]).into(),
            Series::new("state".into(), &["open", "closed", "open"]).into(),
            Series::new("score".into(), &[10.0f64, 20.0, 30.0]).into(),
        ],
    )?;
    let root = std::env::temp_dir().join(format!("cassandra_contract_{}", std::process::id()));
    fs::create_dir_all(&root)?;
    let yaml_path = root.join("contract.yaml");
    fs::write(
        &yaml_path,
        r#"
schema:
  id: int64
  state: string
  score: float64
rules:
  - type: not_null
    column: id
  - type: unique
    column: id
  - type: min_value
    column: score
    value: 0
  - type: max_value
    column: score
    value: 100
  - type: regex
    column: state
    pattern: "^(open|closed)$"
  - type: allowed_set
    column: state
    values: [open, closed]
"#,
    )?;
    let report = QualityEngine::verify_contract(&df, &Contract::from_file(&yaml_path)?)?;
    assert!(report.all_passed);
    assert_eq!(report.passed_rules, 6);
    assert!(!report.schema_drift.as_ref().unwrap().is_drifted);

    let json_path = root.join("bad.json");
    fs::write(
        &json_path,
        r#"{"rules":[{"type":"min_value","column":"score","value":15.0},{"type":"regex","column":"state","pattern":"^open$"}]}"#,
    )?;
    let report = QualityEngine::verify_contract(&df, &Contract::from_file(&json_path)?)?;
    assert!(!report.all_passed);
    assert_eq!(report.failed_rules, 2);
    assert!(report.schema_drift.is_none());

    let drift_path = root.join("drift.yaml");
    fs::write(&drift_path, "schema:\n  id: string\nrules: []\n")?;
    let report = QualityEngine::verify_contract(&df, &Contract::from_file(&drift_path)?)?;
    assert!(!report.all_passed);
    assert!(report.schema_drift.unwrap().is_drifted);

    let malformed = root.join("malformed.yaml");
    fs::write(&malformed, "rules: [not: valid")?;
    assert!(Contract::from_file(&malformed).is_err());
    let missing_column = Contract {
        schema: Default::default(),
        rules: vec![QualityRule::NotNull {
            column: "absent".to_owned(),
        }],
    };
    assert!(QualityEngine::verify_contract(&df, &missing_column).is_err());
    let _ = fs::remove_dir_all(root);
    Ok(())
}

#[test]
fn yaml_pipeline_joins_transforms_and_partitions() -> Result<()> {
    use crate::engine::pipeline::PipelineEngine;
    let root = std::env::temp_dir().join(format!("cassandra_pipeline_{}", std::process::id()));
    fs::create_dir_all(&root)?;
    fs::write(
        root.join("events.csv"),
        "id,region,amount\n1,west,10\n2,east,\n3,west,1000\n",
    )?;
    fs::write(
        root.join("regions.csv"),
        "region,category\nwest,a\neast,b\n",
    )?;
    fs::write(
        root.join("pipeline.yaml"),
        r#"
name: smoke
sources:
  - name: events
    path: events.csv
  - name: regions
    path: regions.csv
joins:
  - left: events
    right: regions
    on: [region]
    how: left
transformations:
  - action: filter
    column: id
    op: gt
    value: 1
  - action: impute
    column: amount
    strategy: median
  - action: cast
    column: amount
    to: float64
  - action: winsorize
    column: amount
    lower: 0.25
    upper: 0.75
  - action: derive
    column: doubled
    expression: amount * 2
  - action: drop_nulls
    columns: [category]
  - action: drop_duplicates
    columns: [id]
  - action: limit
    n: 2
sink:
  path: out
  compression: zstd
  partition_by: [category]
"#,
    )?;
    let result = PipelineEngine::execute_file(&root.join("pipeline.yaml"))?;
    assert_eq!(result.height(), 2);
    assert!(result.column("doubled").is_ok());
    assert!(root.join("out").is_dir());
    assert!(fs::read_dir(root.join("out"))?.next().is_some());
    let _ = fs::remove_dir_all(root);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_de_suite() {
        run_all().expect("DE tests should succeed");
    }
}
