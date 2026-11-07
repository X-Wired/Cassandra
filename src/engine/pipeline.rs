use anyhow::{Context, Result, anyhow, bail};
use polars::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

use crate::engine::{sink::SinkEngine, sql::SqlEngine};

pub mod chunked;
mod outputs;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QualityGateMode {
    Report,
    #[default]
    Enforce,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipelineQualityGate {
    pub contract: PathBuf,
    #[serde(default)]
    pub mode: QualityGateMode,
}

#[derive(Debug)]
pub struct ContractFailure {
    pub report: crate::engine::quality::QualityReport,
}
impl std::fmt::Display for ContractFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Output contract failed; sink was not published")
    }
}
impl std::error::Error for ContractFailure {}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipelineSource {
    pub name: String,
    pub path: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_options: Option<crate::core::source_options::SourceReadOptions>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipelineJoin {
    pub left: String,
    pub right: String,
    pub on: Vec<String>,
    #[serde(default)]
    pub how: PipelineJoinType,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PipelineJoinType {
    #[default]
    Inner,
    Left,
    Full,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum PipelineOp {
    Filter {
        column: String,
        op: String,
        value: Value,
    },
    Cast {
        column: String,
        to: String,
    },
    Derive {
        column: String,
        expression: String,
    },
    Winsorize {
        column: String,
        #[serde(default = "default_lower")]
        lower: f64,
        #[serde(default = "default_upper")]
        upper: f64,
    },
    Impute {
        column: String,
        strategy: String,
        #[serde(default)]
        value: Option<Value>,
    },
    DropNulls {
        #[serde(default)]
        columns: Vec<String>,
    },
    DropDuplicates {
        #[serde(default)]
        columns: Vec<String>,
    },
    Limit {
        n: usize,
    },
    FilterNotNull {
        column: String,
    },
}
fn default_lower() -> f64 {
    0.01
}
fn default_upper() -> f64 {
    0.99
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipelineSink {
    pub path: PathBuf,
    #[serde(default = "default_compression")]
    pub compression: String,
    #[serde(default)]
    pub partition_by: Vec<String>,
}
fn default_compression() -> String {
    "uncompressed".to_owned()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipelineOutput {
    #[serde(default)]
    pub name: String,
    #[serde(flatten)]
    pub sink: PipelineSink,
    /// Number of shared steps to apply. None follows the complete shared recipe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_step: Option<usize>,
    #[serde(default)]
    pub transformations: Vec<PipelineOp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<PipelineQualityGate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipelineConfig {
    #[serde(default)]
    pub name: String,
    pub sources: Vec<PipelineSource>,
    #[serde(default)]
    pub joins: Vec<PipelineJoin>,
    #[serde(default)]
    pub transformations: Vec<PipelineOp>,
    pub sink: PipelineSink,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub outputs: Vec<PipelineOutput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<PipelineQualityGate>,
}

pub struct PipelineEngine;
impl PipelineEngine {
    pub fn execute_file(config_path: &Path) -> Result<DataFrame> {
        let content = fs::read_to_string(config_path).map_err(|e| {
            anyhow!(
                "Failed to read pipeline file {}: {e}",
                config_path.display()
            )
        })?;
        let ext = config_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let mut config: PipelineConfig = if ext.eq_ignore_ascii_case("json") {
            serde_json::from_str(&content)?
        } else {
            serde_yaml::from_str(&content)?
        };
        let base = config_path.parent().unwrap_or_else(|| Path::new("."));
        for source in &mut config.sources {
            if source.path.is_relative() {
                source.path = base.join(&source.path);
            }
        }
        if config.sink.path.is_relative() {
            config.sink.path = base.join(&config.sink.path);
        }
        if let Some(gate) = &mut config.quality
            && gate.contract.is_relative()
        {
            gate.contract = base.join(&gate.contract);
        }
        config.resolve_output_paths(base);
        let df = Self::execute(&config)?;
        Self::publish_result(&config, &df, || false)?;
        Ok(df)
    }

    pub fn publish_result(
        config: &PipelineConfig,
        df: &DataFrame,
        cancelled: impl Fn() -> bool,
    ) -> Result<Option<crate::engine::quality::QualityReport>> {
        if !config.outputs.is_empty() {
            return outputs::publish_eager(config, df, &cancelled);
        }
        use crate::{
            engine::quality::{Contract, QualityEngine},
            execution::{ExecutionContext, ExecutionError, ExecutionOptions, storage::Publication},
        };
        if !config.sink.partition_by.is_empty() {
            let destination = crate::execution::storage::canonical_target(&config.sink.path)?;
            for source in &config.sources {
                if crate::execution::storage::canonical_target(&source.path)?
                    .starts_with(&destination)
                {
                    bail!("Partitioned sink must not contain an input source");
                }
            }
        }
        if cancelled() {
            bail!(ExecutionError::Cancelled);
        }
        let quality = if let Some(gate) = &config.quality {
            Some(QualityEngine::verify_contract(
                df,
                &Contract::from_file(&gate.contract)?,
            )?)
        } else {
            None
        };
        if config
            .quality
            .as_ref()
            .is_some_and(|g| matches!(g.mode, QualityGateMode::Enforce))
            && quality.as_ref().is_some_and(|q| !q.all_passed)
        {
            return Err(ContractFailure {
                report: quality.context("Quality report missing")?,
            }
            .into());
        }
        let ctx = ExecutionContext::new(ExecutionOptions::default(), Default::default())?;
        let publication = if config.sink.partition_by.is_empty() {
            Publication::new(&config.sink.path)?
        } else {
            Publication::directory(&config.sink.path)?
        };
        if config.sink.partition_by.is_empty() {
            let mut copy = df.clone();
            SinkEngine::write_parquet_with_compression(
                &mut copy,
                &publication.staging,
                &config.sink.compression,
            )?;
        } else {
            SinkEngine::write_partitioned_parquet(
                df,
                &publication.staging,
                &config.sink.partition_by,
                &config.sink.compression,
            )?;
        }
        if cancelled() {
            bail!(ExecutionError::Cancelled);
        }
        publication.publish(&ctx)?;
        Ok(quality)
    }

    pub fn execute(config: &PipelineConfig) -> Result<DataFrame> {
        Self::execute_with_cancel(config, || false)
    }

    pub fn execute_with_cancel(
        config: &PipelineConfig,
        cancelled: impl Fn() -> bool,
    ) -> Result<DataFrame> {
        if !config.outputs.is_empty() {
            config.validate_outputs()?;
            return Self::execute_with_cancel(
                &config.output_config(&config.effective_outputs()[0])?,
                cancelled,
            );
        }
        let check = || -> Result<()> {
            if cancelled() {
                bail!(crate::execution::ExecutionError::Cancelled);
            }
            Ok(())
        };
        if config.sources.is_empty() {
            bail!("Pipeline must declare at least one source");
        }
        let mut frames = HashMap::new();
        for source in &config.sources {
            check()?;
            if frames.contains_key(&source.name) {
                bail!("Duplicate pipeline source name '{}'", source.name);
            }
            frames.insert(
                source.name.clone(),
                crate::core::loader::load_data_with_options(
                    &source.path,
                    None,
                    source.read_options.as_ref(),
                )?,
            );
        }
        let mut base = config.sources[0].name.clone();
        for join in &config.joins {
            check()?;
            let left = frames
                .get(&join.left)
                .ok_or_else(|| anyhow!("Unknown join left source '{}'", join.left))?
                .clone();
            let right = frames
                .get(&join.right)
                .ok_or_else(|| anyhow!("Unknown join right source '{}'", join.right))?;
            if join.on.is_empty() {
                bail!(
                    "Join between '{}' and '{}' needs at least one key",
                    join.left,
                    join.right
                );
            }
            let keys = join.on.iter().map(String::as_str).collect::<Vec<_>>();
            let how = match join.how {
                PipelineJoinType::Inner => JoinType::Inner,
                PipelineJoinType::Left => JoinType::Left,
                PipelineJoinType::Full => JoinType::Full,
            };
            let joined = left.join(right, keys.clone(), keys, JoinArgs::new(how), None)?;
            frames.insert(join.left.clone(), joined);
            base = join.left.clone();
        }
        let mut df = frames
            .remove(&base)
            .ok_or_else(|| anyhow!("Pipeline base source '{base}' was not found"))?;
        for operation in &config.transformations {
            check()?;
            df = apply_operation(df, operation)?;
        }
        Ok(df)
    }
}

fn apply_operation(mut df: DataFrame, operation: &PipelineOp) -> Result<DataFrame> {
    match operation {
        PipelineOp::Filter { column, op, value } => {
            if value.is_null() && (op == "eq" || op == "ne") {
                let predicate = if op == "eq" { "IS NULL" } else { "IS NOT NULL" };
                return sql_select(
                    &df,
                    &format!("SELECT * FROM data WHERE {} {predicate}", ident(column)),
                );
            }
            let operator = match op.as_str() {
                "eq" => "=",
                "ne" => "<>",
                "gt" => ">",
                "gte" => ">=",
                "lt" => "<",
                "lte" => "<=",
                other => bail!("Unsupported filter operator '{other}'"),
            };
            let pred = format!("{} {operator} {}", ident(column), sql_value(value));
            sql_select(&df, &format!("SELECT * FROM data WHERE {pred}"))
        }
        PipelineOp::Cast { column, to } => {
            let target = sql_type(to)?;
            replace_column(
                &mut df,
                column,
                &format!("CAST({} AS {target})", ident(column)),
            )?;
            Ok(df)
        }
        PipelineOp::Derive { column, expression } => {
            replace_column(&mut df, column, &format!("({expression})"))?;
            Ok(df)
        }
        PipelineOp::Winsorize {
            column,
            lower,
            upper,
        } => {
            if !(0.0..=0.5).contains(lower) || !(0.5..=1.0).contains(upper) || lower >= upper {
                bail!("Winsorize quantiles must satisfy 0 <= lower < upper <= 1 and straddle 0.5");
            }
            let series = df
                .column(column)?
                .as_materialized_series()
                .cast(&DataType::Float64)?;
            let mut values = series.f64()?.iter().flatten().collect::<Vec<_>>();
            if values.is_empty() {
                return Ok(df);
            }
            values.sort_by(f64::total_cmp);
            let lo = quantile(&values, *lower);
            let hi = quantile(&values, *upper);
            replace_column(
                &mut df,
                column,
                &format!(
                    "CASE WHEN {} < {lo} THEN {lo} WHEN {} > {hi} THEN {hi} ELSE {} END",
                    ident(column),
                    ident(column),
                    ident(column)
                ),
            )?;
            Ok(df)
        }
        PipelineOp::Impute {
            column,
            strategy,
            value,
        } => {
            let fill = match strategy.as_str() {
                "constant" => sql_value(
                    value
                        .as_ref()
                        .ok_or_else(|| anyhow!("constant imputation requires a value"))?,
                ),
                "mean" | "median" => {
                    let series = df
                        .column(column)?
                        .as_materialized_series()
                        .cast(&DataType::Float64)?;
                    let v = if strategy == "mean" {
                        series.mean()
                    } else {
                        series.median()
                    }
                    .ok_or_else(|| anyhow!("Cannot compute {strategy} for '{column}'"))?;
                    v.to_string()
                }
                "mode" => {
                    let mut engine = SqlEngine::new();
                    engine.register_table("data", df.clone());
                    let mode = engine.execute(&format!("SELECT {} FROM data WHERE {} IS NOT NULL GROUP BY {} ORDER BY COUNT(*) DESC LIMIT 1", ident(column), ident(column), ident(column)))?;
                    if mode.height() == 0 {
                        return Ok(df);
                    }
                    sql_value_from_any(
                        mode.get_row(0)?
                            .0
                            .first()
                            .ok_or_else(|| anyhow!("Mode result was empty"))?,
                    )
                }
                other => bail!("Unsupported imputation strategy '{other}'"),
            };
            replace_column(
                &mut df,
                column,
                &format!("COALESCE({}, {fill})", ident(column)),
            )?;
            Ok(df)
        }
        PipelineOp::DropNulls { columns } => {
            if columns.is_empty() {
                df.drop_nulls::<String>(None).map_err(Into::into)
            } else {
                df.drop_nulls(Some(columns.as_slice())).map_err(Into::into)
            }
        }
        PipelineOp::DropDuplicates { columns } => {
            let subset = if columns.is_empty() {
                None
            } else {
                Some(columns.clone())
            };
            df.unique::<Vec<String>, String>(subset.as_deref(), UniqueKeepStrategy::First, None)
                .map_err(Into::into)
        }
        PipelineOp::Limit { n } => Ok(df.head(Some(*n))),
        PipelineOp::FilterNotNull { column } => {
            let mask = df.column(column)?.is_not_null();
            df.filter(&mask).map_err(Into::into)
        }
    }
}

#[cfg(test)]
mod cancellation_tests {
    use super::*;

    #[test]
    fn pipeline_observes_cancellation_before_loading_sources() {
        let config = PipelineConfig {
            name: "cancel-me".to_owned(),
            sources: vec![PipelineSource {
                name: "source".to_owned(),
                path: PathBuf::from("missing.csv"),
                read_options: None,
            }],
            joins: Vec::new(),
            transformations: Vec::new(),
            sink: PipelineSink {
                path: PathBuf::from("output.parquet"),
                compression: "snappy".to_owned(),
                partition_by: Vec::new(),
            },
            quality: None,
            outputs: Vec::new(),
        };
        let error = PipelineEngine::execute_with_cancel(&config, || true).unwrap_err();
        assert!(error.to_string().contains("cancelled"));
    }
}

fn sql_select(df: &DataFrame, query: &str) -> Result<DataFrame> {
    let mut sql = SqlEngine::new();
    sql.register_table("data", df.clone());
    sql.execute(query)
}
fn replace_column(df: &mut DataFrame, column: &str, expression: &str) -> Result<()> {
    let mut sql = SqlEngine::new();
    sql.register_table("data", df.clone());
    let value = sql.execute(&format!(
        "SELECT ({expression}) AS {} FROM data",
        ident(column)
    ))?;
    df.with_column(value.column(column)?.clone())?;
    Ok(())
}
fn ident(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}
fn sql_value(v: &Value) -> String {
    match v {
        Value::Null => "NULL".into(),
        Value::String(s) => format!("'{}'", s.replace('\'', "''")),
        _ => v.to_string(),
    }
}
fn sql_value_from_any(v: &AnyValue<'_>) -> String {
    match v {
        AnyValue::String(s) => sql_value(&Value::String((*s).to_owned())),
        AnyValue::StringOwned(s) => sql_value(&Value::String(s.to_string())),
        AnyValue::Null => "NULL".into(),
        _ => v.to_string(),
    }
}
fn sql_type(value: &str) -> Result<&'static str> {
    match value.to_ascii_lowercase().as_str() {
        "string" | "str" => Ok("VARCHAR"),
        "bool" | "boolean" => Ok("BOOLEAN"),
        "i8" | "int8" | "i16" | "int16" | "i32" | "int32" => Ok("INTEGER"),
        "i64" | "int64" | "int" => Ok("BIGINT"),
        "f32" | "float32" => Ok("REAL"),
        "f64" | "float64" | "float" | "double" => Ok("DOUBLE"),
        other => bail!("Unsupported cast target '{other}'"),
    }
}
fn quantile(values: &[f64], q: f64) -> f64 {
    let position = q * values.len().saturating_sub(1) as f64;
    let lo = position.floor() as usize;
    let hi = position.ceil() as usize;
    values[lo] + (values[hi] - values[lo]) * position.fract()
}
