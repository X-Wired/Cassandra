use polars::prelude::*;
use std::collections::{HashMap, HashSet};

/// Column metadata extracted during schema introspection
#[derive(Debug, Clone, PartialEq)]
pub struct ColumnInfo {
    pub name: String,
    pub dtype: DataType,
    pub is_numeric: bool,
}

/// Introspected dataset schema summary
#[derive(Debug, Clone)]
pub struct SchemaSummary {
    pub columns: Vec<ColumnInfo>,
    pub num_columns: usize,
}

impl SchemaSummary {
    pub fn from_schema(schema: &Schema) -> Self {
        let mut columns = Vec::new();
        for (name, dtype) in schema.iter() {
            let is_numeric = is_numeric_dtype(dtype);
            columns.push(ColumnInfo {
                name: name.to_string(),
                dtype: dtype.clone(),
                is_numeric,
            });
        }
        let num_columns = columns.len();
        Self {
            columns,
            num_columns,
        }
    }

    pub fn from_dataframe(df: &DataFrame) -> Self {
        Self::from_schema(&df.schema())
    }

    pub fn column_names(&self) -> Vec<String> {
        self.columns.iter().map(|c| c.name.clone()).collect()
    }

    pub fn numeric_column_names(&self) -> Vec<String> {
        self.columns
            .iter()
            .filter(|c| c.is_numeric)
            .map(|c| c.name.clone())
            .collect()
    }

    pub fn categorical_column_names(&self) -> Vec<String> {
        self.columns
            .iter()
            .filter(|c| !c.is_numeric)
            .map(|c| c.name.clone())
            .collect()
    }
}

/// Helper function to determine if a Polars DataType is numeric
pub fn is_numeric_dtype(dtype: &DataType) -> bool {
    matches!(
        dtype,
        DataType::Int8
            | DataType::Int16
            | DataType::Int32
            | DataType::Int64
            | DataType::UInt8
            | DataType::UInt16
            | DataType::UInt32
            | DataType::UInt64
            | DataType::Float32
            | DataType::Float64
    )
}

/// Represents schema drift comparison between expected and actual schemas
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct SchemaDriftReport {
    pub is_drifted: bool,
    pub missing_columns: Vec<String>,
    pub unexpected_columns: Vec<String>,
    pub type_mismatches: Vec<(String, String, String)>, // (col_name, expected, actual)
}

impl SchemaDriftReport {
    pub fn is_clean(&self) -> bool {
        !self.is_drifted
    }

    pub fn summary(&self) -> String {
        if self.is_clean() {
            return "Schema matches expected structure perfectly (no drift).".to_string();
        }

        let mut lines = Vec::new();
        lines.push("⚠️ Schema Drift Detected:".to_string());
        if !self.missing_columns.is_empty() {
            lines.push(format!("  - Missing Columns: {:?}", self.missing_columns));
        }
        if !self.unexpected_columns.is_empty() {
            lines.push(format!(
                "  - Unexpected Columns: {:?}",
                self.unexpected_columns
            ));
        }
        if !self.type_mismatches.is_empty() {
            lines.push("  - Type Mismatches:".to_string());
            for (col, exp, act) in &self.type_mismatches {
                lines.push(format!("    * {}: expected {}, found {}", col, exp, act));
            }
        }
        lines.join("\n")
    }
}

/// Tracker to detect schema drift against baseline schemas
pub struct SchemaDriftTracker;

impl SchemaDriftTracker {
    pub fn compare(expected: &Schema, actual: &Schema) -> SchemaDriftReport {
        let expected_map: HashMap<String, DataType> = expected
            .iter()
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect();
        let actual_map: HashMap<String, DataType> = actual
            .iter()
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect();

        let expected_keys: HashSet<String> = expected_map.keys().cloned().collect();
        let actual_keys: HashSet<String> = actual_map.keys().cloned().collect();

        let mut missing_columns: Vec<String> =
            expected_keys.difference(&actual_keys).cloned().collect();

        let mut unexpected_columns: Vec<String> =
            actual_keys.difference(&expected_keys).cloned().collect();
        missing_columns.sort();
        unexpected_columns.sort();

        let mut type_mismatches = Vec::new();
        for key in expected_keys.intersection(&actual_keys) {
            let exp_dt = &expected_map[key];
            let act_dt = &actual_map[key];
            if exp_dt != act_dt {
                type_mismatches.push((
                    key.clone(),
                    format!("{:?}", exp_dt),
                    format!("{:?}", act_dt),
                ));
            }
        }
        type_mismatches.sort_by(|a, b| a.0.cmp(&b.0));

        let is_drifted = !missing_columns.is_empty()
            || !unexpected_columns.is_empty()
            || !type_mismatches.is_empty();

        SchemaDriftReport {
            is_drifted,
            missing_columns,
            unexpected_columns,
            type_mismatches,
        }
    }
}
