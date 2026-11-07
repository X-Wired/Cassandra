use anyhow::{Result, anyhow};
use comfy_table::{Table, presets::UTF8_FULL};
use polars::prelude::*;
use polars::sql::SQLContext;
use std::path::Path;

use crate::core::loader::scan_file;

/// SQL query execution engine using Polars SQLContext
pub struct SqlEngine {
    context: SQLContext,
}

/// Render query results as a readable Unicode table for interactive terminals.
pub fn format_table(df: &DataFrame) -> Result<Table> {
    let mut table = Table::new();
    table.load_preset(UTF8_FULL);
    table.set_header(
        df.get_column_names()
            .iter()
            .map(|name| name.as_str().to_owned())
            .collect::<Vec<_>>(),
    );

    for row_index in 0..df.height() {
        let row = df
            .get_row(row_index)
            .map_err(|e| anyhow!("Failed to format query result row: {}", e))?;
        table.add_row(row.0.iter().map(ToString::to_string).collect::<Vec<_>>());
    }
    Ok(table)
}

impl Default for SqlEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl SqlEngine {
    pub fn new() -> Self {
        Self {
            context: SQLContext::new(),
        }
    }

    /// Register a DataFrame under a table name in the SQL context
    pub fn register_table(&mut self, name: &str, df: DataFrame) {
        self.context.register(name, df.lazy());
    }

    /// Register a file lazily under a table name
    pub fn register_file(&mut self, name: &str, filepath: &Path) -> Result<()> {
        let lf = scan_file(filepath, None)?;
        self.context.register(name, lf);
        Ok(())
    }

    /// Execute a SQL query and return the resulting DataFrame
    pub fn execute(&mut self, query: &str) -> Result<DataFrame> {
        self.plan(query)?
            .collect()
            .map_err(|e| anyhow!("Failed to collect SQL query results: {}", e))
    }

    pub fn register_lazy(&mut self, name: &str, plan: LazyFrame) {
        self.context.register(name, plan);
    }

    pub fn plan(&mut self, query: &str) -> Result<LazyFrame> {
        let query = self.register_path_sources(query)?;
        let lf = self
            .context
            .execute(&query)
            .map_err(|e| anyhow!("SQL query execution failed: {}", e))?;
        Ok(lf)
    }

    pub fn plan_with_loader(
        &mut self,
        query: &str,
        loader: impl FnMut(&Path) -> Result<LazyFrame>,
    ) -> Result<LazyFrame> {
        let query = self.register_path_sources_with(query, loader)?;
        Ok(self.context.execute(&query)?)
    }

    pub fn referenced_paths(query: &str) -> Result<Vec<std::path::PathBuf>> {
        let mut paths = Vec::new();
        Self::new().register_path_sources_with(query, |path| {
            paths.push(path.to_path_buf());
            Ok(DataFrame::empty().lazy())
        })?;
        Ok(paths)
    }

    /// Treat single-quoted paths following FROM or JOIN as lazy file sources.
    /// This allows queries such as `SELECT * FROM 'orders.parquet'` without a
    /// separate registration flag, while ordinary named tables remain supported.
    fn register_path_sources(&mut self, query: &str) -> Result<String> {
        self.register_path_sources_with(query, |path| scan_file(path, None))
    }

    fn register_path_sources_with(
        &mut self,
        query: &str,
        mut loader: impl FnMut(&Path) -> Result<LazyFrame>,
    ) -> Result<String> {
        let bytes = query.as_bytes();
        let mut replacements = Vec::new();
        let mut cursor = 0;
        let mut source_index = 0;

        while cursor < bytes.len() {
            match bytes[cursor] {
                b'\'' | b'"' => {
                    let quote = bytes[cursor];
                    cursor += 1;
                    while cursor < bytes.len() {
                        if bytes[cursor] == quote {
                            if quote == b'\'' && bytes.get(cursor + 1) == Some(&b'\'') {
                                cursor += 2;
                            } else {
                                cursor += 1;
                                break;
                            }
                        } else {
                            cursor += 1;
                        }
                    }
                }
                byte if byte.is_ascii_alphabetic() || byte == b'_' => {
                    let start = cursor;
                    cursor += 1;
                    while cursor < bytes.len()
                        && (bytes[cursor].is_ascii_alphanumeric() || bytes[cursor] == b'_')
                    {
                        cursor += 1;
                    }

                    let keyword = &query[start..cursor];
                    if keyword.eq_ignore_ascii_case("from") || keyword.eq_ignore_ascii_case("join")
                    {
                        let mut path_start = cursor;
                        while path_start < bytes.len() && bytes[path_start].is_ascii_whitespace() {
                            path_start += 1;
                        }
                        if bytes.get(path_start) == Some(&b'\'') {
                            let mut path_end = path_start + 1;
                            let mut path = String::new();
                            while path_end < bytes.len() {
                                if bytes[path_end] == b'\'' {
                                    if bytes.get(path_end + 1) == Some(&b'\'') {
                                        path.push('\'');
                                        path_end += 2;
                                        continue;
                                    }
                                    break;
                                }
                                let char_start = path_end;
                                let ch = query[char_start..].chars().next().ok_or_else(|| {
                                    anyhow!("Invalid UTF-8 boundary in SQL file path")
                                })?;
                                path.push(ch);
                                path_end += ch.len_utf8();
                            }
                            if path_end < bytes.len() && !path.is_empty() {
                                let table_name = format!("__cassandra_source_{source_index}");
                                self.context
                                    .register(&table_name, loader(Path::new(&path))?);
                                replacements.push((path_start, path_end + 1, table_name));
                                source_index += 1;
                                cursor = path_end + 1;
                            }
                        }
                    }
                }
                _ => cursor += 1,
            }
        }

        let mut rewritten = query.to_owned();
        for (start, end, table_name) in replacements.into_iter().rev() {
            rewritten.replace_range(start..end, &table_name);
        }
        Ok(rewritten)
    }
}
