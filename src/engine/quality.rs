use anyhow::{Result, anyhow, bail};
use polars::prelude::*;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, fs, path::Path};

use crate::core::schema::{SchemaDriftReport, SchemaDriftTracker};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum QualityRule {
    NotNull {
        column: String,
    },
    Unique {
        column: String,
    },
    MinValue {
        column: String,
        value: f64,
    },
    MaxValue {
        column: String,
        value: f64,
    },
    Regex {
        column: String,
        pattern: String,
    },
    AllowedSet {
        column: String,
        values: Vec<Value>,
    },
    RowCount {
        #[serde(default)]
        min: Option<u64>,
        #[serde(default)]
        max: Option<u64>,
    },
    NullRatioMax {
        column: String,
        value: f64,
    },
    #[serde(skip)]
    Range {
        column: String,
        min: Option<f64>,
        max: Option<f64>,
    },
    #[serde(skip)]
    AllowedValues {
        column: String,
        values: Vec<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Contract {
    #[serde(default)]
    pub schema: BTreeMap<String, String>,
    #[serde(default)]
    pub rules: Vec<QualityRule>,
}

impl Contract {
    pub fn from_file(path: &Path) -> Result<Self> {
        let text = fs::read_to_string(path)
            .map_err(|e| anyhow!("Failed to read contract {}: {e}", path.display()))?;
        let ext = path
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or_default();
        let contract = if ext.eq_ignore_ascii_case("json") {
            serde_json::from_str(&text)?
        } else if ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml") {
            serde_yaml::from_str(&text)?
        } else {
            bail!("Unsupported contract extension '.{ext}'; use .json, .yaml, or .yml")
        };
        Ok(contract)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ViolationExample {
    pub row_index: u64,
    pub values: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleCheckResult {
    pub rule: String,
    pub column: String,
    pub passed: bool,
    pub violation_count: usize,
    pub details: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub examples: Vec<ViolationExample>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QualityReport {
    pub all_passed: bool,
    pub total_rules: usize,
    pub passed_rules: usize,
    pub failed_rules: usize,
    pub results: Vec<RuleCheckResult>,
    pub schema_drift: Option<SchemaDriftReport>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub example_columns: Vec<String>,
}

pub struct QualityEngine;

impl QualityEngine {
    pub fn verify(df: &DataFrame, rules: &[QualityRule]) -> Result<QualityReport> {
        Self::verify_contract(
            df,
            &Contract {
                schema: BTreeMap::new(),
                rules: rules.to_vec(),
            },
        )
    }

    pub fn verify_contract(df: &DataFrame, contract: &Contract) -> Result<QualityReport> {
        if contract.rules.is_empty() && contract.schema.is_empty() {
            bail!("Contract must declare at least one rule or an expected schema");
        }
        let mut results = Vec::with_capacity(contract.rules.len());
        for rule in &contract.rules {
            let result = match rule {
                QualityRule::RowCount { min, max } => {
                    if min.zip(*max).is_some_and(|(a, b)| a > b) {
                        bail!("row_count min exceeds max");
                    }
                    let n = df.height() as u64;
                    result(
                        "row_count",
                        "",
                        min.unwrap_or(0)
                            .saturating_sub(n)
                            .saturating_add(n.saturating_sub(max.unwrap_or(u64::MAX)))
                            as usize,
                        "row count outside bounds",
                    )
                }
                QualityRule::NullRatioMax { column, value } => {
                    if !value.is_finite() || !(0.0..=1.0).contains(value) {
                        bail!("null_ratio_max value must be between 0 and 1");
                    }
                    let nulls = df.column(column)?.null_count();
                    let ratio = if df.height() == 0 {
                        0.0
                    } else {
                        nulls as f64 / df.height() as f64
                    };
                    result(
                        "null_ratio_max",
                        column,
                        if ratio > *value { nulls } else { 0 },
                        "null ratio exceeds maximum",
                    )
                }
                QualityRule::NotNull { column } => {
                    let count = df.column(column)?.null_count();
                    result("not_null", column, count, "null value(s) found")
                }
                QualityRule::Unique { column } => {
                    let s = df.column(column)?.as_materialized_series();
                    let count = s.len().saturating_sub(s.n_unique()?);
                    result("unique", column, count, "duplicate value(s) found")
                }
                QualityRule::MinValue { column, value } => {
                    let s = df
                        .column(column)?
                        .as_materialized_series()
                        .cast(&DataType::Float64)?;
                    let count = s.f64()?.iter().flatten().filter(|v| v < value).count();
                    result("min_value", column, count, &format!("values below {value}"))
                }
                QualityRule::MaxValue { column, value } => {
                    let s = df
                        .column(column)?
                        .as_materialized_series()
                        .cast(&DataType::Float64)?;
                    let count = s.f64()?.iter().flatten().filter(|v| v > value).count();
                    result("max_value", column, count, &format!("values above {value}"))
                }
                QualityRule::Regex { column, pattern } => {
                    let regex = Regex::new(pattern)
                        .map_err(|e| anyhow!("Invalid regex for column '{column}': {e}"))?;
                    let s = df
                        .column(column)?
                        .as_materialized_series()
                        .cast(&DataType::String)?;
                    let count = s
                        .str()?
                        .iter()
                        .flatten()
                        .filter(|v| !regex.is_match(v))
                        .count();
                    result("regex", column, count, "value(s) did not match the pattern")
                }
                QualityRule::AllowedSet { column, values } => {
                    let allowed = values.iter().map(scalar_text).collect::<Vec<_>>();
                    let s = df
                        .column(column)?
                        .as_materialized_series()
                        .cast(&DataType::String)?;
                    let count = s
                        .str()?
                        .iter()
                        .flatten()
                        .filter(|v| !allowed.iter().any(|a| a == v))
                        .count();
                    result(
                        "allowed_set",
                        column,
                        count,
                        "value(s) were outside the allowed set",
                    )
                }
                QualityRule::Range { column, min, max } => {
                    let s = df
                        .column(column)?
                        .as_materialized_series()
                        .cast(&DataType::Float64)?;
                    let count = s
                        .f64()?
                        .iter()
                        .flatten()
                        .filter(|v| min.is_some_and(|m| *v < m) || max.is_some_and(|m| *v > m))
                        .count();
                    result(
                        "range",
                        column,
                        count,
                        "value(s) were outside the requested range",
                    )
                }
                QualityRule::AllowedValues { column, values } => {
                    let allowed = values.iter().map(String::as_str).collect::<Vec<_>>();
                    let s = df
                        .column(column)?
                        .as_materialized_series()
                        .cast(&DataType::String)?;
                    let count = s
                        .str()?
                        .iter()
                        .flatten()
                        .filter(|v| !allowed.contains(v))
                        .count();
                    result(
                        "allowed_values",
                        column,
                        count,
                        "value(s) were outside the allowed values",
                    )
                }
            };
            results.push(result);
        }

        let passed_rules = results.iter().filter(|r| r.passed).count();
        let failed_rules = results.len() - passed_rules;
        let schema_drift = if contract.schema.is_empty() {
            None
        } else {
            let expected = expected_schema(&contract.schema)?;
            Some(SchemaDriftTracker::compare(&expected, &df.schema()))
        };
        let schema_passed = schema_drift.as_ref().is_none_or(|r| !r.is_drifted);
        Ok(QualityReport {
            all_passed: failed_rules == 0 && schema_passed,
            total_rules: results.len(),
            passed_rules,
            failed_rules,
            results,
            schema_drift,
            example_columns: vec![],
        })
    }

    /// Validate the complete lazy dataset. Only small scalar reports are collected.
    pub fn verify_lazy(
        plan: LazyFrame,
        contract: &Contract,
        ctx: &crate::execution::ExecutionContext,
    ) -> Result<QualityReport> {
        use crate::execution::{external, fold_batches};
        if contract.rules.is_empty() && contract.schema.is_empty() {
            bail!("Contract must declare at least one rule or an expected schema");
        }
        let mut schema_plan = plan.clone();
        let schema = schema_plan.collect_schema()?;
        let mut results = Vec::new();
        for rule in &contract.rules {
            ctx.check()?;
            let result = match rule {
                QualityRule::Unique { column } => {
                    let selected = plan.clone().select([col(column)]);
                    let n = fold_batches(selected.clone(), ctx, 0usize, |n, df| {
                        *n += df.height();
                        Ok(())
                    })?;
                    let distinct =
                        external::unique_count(selected, std::slice::from_ref(column), ctx)?;
                    result(
                        "unique",
                        column,
                        n.saturating_sub(distinct as usize),
                        "duplicate value(s) found",
                    )
                }
                QualityRule::RowCount { .. } => {
                    let n = fold_batches(
                        plan.clone().select([len().alias("n")]),
                        ctx,
                        0u64,
                        |n, df| {
                            *n += df.column("n")?.get(0)?.try_extract::<u64>()?;
                            Ok(())
                        },
                    )?;
                    let single =
                        DataFrame::new(1, vec![Series::new("_row".into(), [1i32]).into()])?;
                    let mut checked = Self::verify(&single, std::slice::from_ref(rule))?
                        .results
                        .remove(0);
                    if let QualityRule::RowCount { min, max } = rule {
                        let violations = min
                            .unwrap_or(0)
                            .saturating_sub(n)
                            .saturating_add(n.saturating_sub(max.unwrap_or(u64::MAX)));
                        checked = result(
                            "row_count",
                            "",
                            usize::try_from(violations)?,
                            "row count outside bounds",
                        );
                    }
                    checked
                }
                QualityRule::NullRatioMax { column, value } => {
                    if !value.is_finite() || !(0.0..=1.0).contains(value) {
                        bail!("null_ratio_max value must be between 0 and 1");
                    }
                    let column_name = column.clone();
                    let (n, nulls) = fold_batches(
                        plan.clone().select([col(column)]),
                        ctx,
                        (0usize, 0usize),
                        move |s, df| {
                            s.0 += df.height();
                            s.1 += df.column(&column_name)?.null_count();
                            Ok(())
                        },
                    )?;
                    let ratio = if n == 0 { 0.0 } else { nulls as f64 / n as f64 };
                    result(
                        "null_ratio_max",
                        column,
                        if ratio > *value { nulls } else { 0 },
                        "null ratio exceeds maximum",
                    )
                }
                _ => {
                    let rule = rule.clone();
                    let empty = DataFrame::empty_with_schema(&schema);
                    let initial = Self::verify(&empty, std::slice::from_ref(&rule))?
                        .results
                        .remove(0);
                    let mut checked = fold_batches(plan.clone(), ctx, initial, move |s, df| {
                        let r = Self::verify(&df, std::slice::from_ref(&rule))?
                            .results
                            .remove(0);
                        s.violation_count += r.violation_count;
                        s.passed &= r.passed;
                        Ok(())
                    })?;
                    checked.details = if checked.passed {
                        "passed".into()
                    } else {
                        format!(
                            "{} violation(s) over the complete dataset",
                            checked.violation_count
                        )
                    };
                    checked
                }
            };
            results.push(result);
        }
        let schema_drift = if contract.schema.is_empty() {
            None
        } else {
            Some(SchemaDriftTracker::compare(
                &expected_schema(&contract.schema)?,
                &schema,
            ))
        };
        let passed_rules = results.iter().filter(|r| r.passed).count();
        let failed_rules = results.len() - passed_rules;
        Ok(QualityReport {
            all_passed: failed_rules == 0 && schema_drift.as_ref().is_none_or(|d| !d.is_drifted),
            total_rules: results.len(),
            passed_rules,
            failed_rules,
            results,
            schema_drift,
            example_columns: vec![],
        })
    }
    /// Exact validation plus optional bounded witnesses. Global bounds and schema
    /// checks deliberately have no invented row examples.
    pub fn verify_lazy_with_examples(
        plan: LazyFrame,
        contract: &Contract,
        ctx: &crate::execution::ExecutionContext,
        include: bool,
    ) -> Result<QualityReport> {
        use crate::execution::{external, fold_batches};
        let mut report = Self::verify_lazy(plan.clone(), contract, ctx)?;
        if !include {
            return Ok(report);
        }
        let schema = plan.clone().collect_schema()?;
        report.example_columns = schema
            .iter_names()
            .take(100)
            .map(ToString::to_string)
            .collect();
        let mut remaining = 200usize;
        for (index, rule) in contract.rules.iter().enumerate() {
            if report.results[index].passed || remaining == 0 {
                continue;
            }
            if matches!(rule, QualityRule::RowCount { .. }) {
                continue;
            }
            let limit = remaining.min(20);
            let mut ordinals = std::collections::BTreeSet::new();
            if let QualityRule::Unique { column } = rule {
                let (path, _) = external::keys(
                    plan.clone().select([col(column)]),
                    std::slice::from_ref(column),
                    ctx,
                )?;
                let mut reader = external::SortedReader::open(&path)?;
                let mut previous: Option<Vec<u8>> = None;
                while let Some(record) = reader.next_record()? {
                    ctx.check()?;
                    if previous.as_ref() == Some(&record.key) {
                        ordinals.insert(record.ordinal);
                        if ordinals.len() > limit {
                            ordinals.pop_last();
                        }
                    }
                    previous = Some(record.key);
                }
            }
            let rule = rule.clone();
            let (_, examples) =
                fold_batches(plan.clone(), ctx, (0u64, Vec::new()), move |state, df| {
                    if state.1.len() < limit {
                        let unique = matches!(rule, QualityRule::Unique { .. });
                        let has_failures =
                            unique || !Self::verify(&df, std::slice::from_ref(&rule))?.all_passed;
                        if has_failures {
                            for row in 0..df.height() {
                                if state.1.len() >= limit {
                                    break;
                                }
                                let ordinal = state.0 + row as u64;
                                let fails = if unique {
                                    ordinals.contains(&ordinal)
                                } else {
                                    !Self::verify(
                                        &df.slice(row as i64, 1),
                                        std::slice::from_ref(&rule),
                                    )?
                                    .all_passed
                                };
                                if fails {
                                    let values = df
                                        .columns()
                                        .iter()
                                        .take(100)
                                        .map(|c| {
                                            c.get(row).map(|v| {
                                                let text = v.to_string();
                                                let mut chars = text.chars();
                                                let mut value =
                                                    chars.by_ref().take(256).collect::<String>();
                                                if chars.next().is_some() {
                                                    value.push('…');
                                                }
                                                value
                                            })
                                        })
                                        .collect::<PolarsResult<Vec<_>>>()?;
                                    state.1.push(ViolationExample {
                                        row_index: ordinal,
                                        values,
                                    });
                                }
                            }
                        }
                    }
                    state.0 += df.height() as u64;
                    Ok(())
                })?;
            remaining -= examples.len();
            report.results[index].examples = examples;
        }
        Ok(report)
    }
}

fn result(rule: &str, column: &str, violations: usize, message: &str) -> RuleCheckResult {
    RuleCheckResult {
        examples: vec![],
        rule: rule.to_owned(),
        column: column.to_owned(),
        passed: violations == 0,
        violation_count: violations,
        details: if violations == 0 {
            "passed".to_owned()
        } else {
            format!("{violations} {message}")
        },
    }
}

fn scalar_text(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        _ => value.to_string(),
    }
}

fn expected_schema(schema: &BTreeMap<String, String>) -> Result<Schema> {
    schema
        .iter()
        .map(|(name, dtype)| {
            let dtype = match dtype.to_ascii_lowercase().as_str() {
                "bool" | "boolean" => DataType::Boolean,
                "i8" | "int8" => DataType::Int8,
                "i16" | "int16" => DataType::Int16,
                "i32" | "int32" => DataType::Int32,
                "i64" | "int64" | "int" => DataType::Int64,
                "u8" | "uint8" => DataType::UInt8,
                "u16" | "uint16" => DataType::UInt16,
                "u32" | "uint32" => DataType::UInt32,
                "u64" | "uint64" => DataType::UInt64,
                "f32" | "float32" => DataType::Float32,
                "f64" | "float64" | "float" | "double" => DataType::Float64,
                "string" | "str" => DataType::String,
                other => bail!("Unsupported expected schema type '{other}' for column '{name}'"),
            };
            Ok((name.clone().into(), dtype))
        })
        .collect()
}
