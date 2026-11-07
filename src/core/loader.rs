use anyhow::{Result, anyhow, bail};
use calamine::{Data, Reader, open_workbook_auto};
use log::{info, warn};
use polars::prelude::*;
use std::fs::File;
use std::io::BufReader;
use std::path::Path;

use super::formats::FileFormat;

/// Scans a file into a Polars LazyFrame for out-of-core streaming and query optimization.
pub fn scan_file(filepath: &Path, chunksize: Option<usize>) -> Result<LazyFrame> {
    if !filepath.exists() {
        bail!("File '{}' does not exist.", filepath.display());
    }

    let format = FileFormat::detect(filepath).ok_or_else(|| {
        let ext = filepath
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown");
        anyhow!("Unsupported or unrecognized file format: .{}", ext)
    })?;

    info!("Lazy scanning dataset as format: {}", format.name());

    match format {
        FileFormat::Parquet => scan_parquet_file(filepath, chunksize),
        FileFormat::Ipc => scan_ipc_file(filepath, chunksize),
        FileFormat::Csv => scan_csv_file(filepath, b',', chunksize),
        FileFormat::Tsv => scan_csv_file(filepath, b'\t', chunksize),
        FileFormat::NdJson => scan_ndjson_file(filepath, chunksize),
        FileFormat::Json => {
            // Standard JSON cannot be scanned lazily in chunks; load eagerly and convert to lazy
            let df = load_json(filepath)?;
            let mut lf = df.lazy();
            if let Some(n) = chunksize {
                lf = lf.limit(n as IdxSize);
            }
            Ok(lf)
        }
        FileFormat::Excel => {
            // Excel is loaded via calamine workbook parser and converted to lazy
            let df = load_excel(filepath)?;
            let mut lf = df.lazy();
            if let Some(n) = chunksize {
                lf = lf.limit(n as IdxSize);
            }
            Ok(lf)
        }
    }
}

/// Eagerly loads a dataset into a Polars DataFrame (preserving 100% backward compatibility).
pub fn load_data(filepath: &Path, chunksize: Option<usize>) -> Result<DataFrame> {
    if !filepath.exists() {
        bail!("File '{}' does not exist.", filepath.display());
    }

    let format = FileFormat::detect(filepath).ok_or_else(|| {
        let ext = filepath
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown");
        anyhow!("Unsupported file type: .{}", ext)
    })?;

    let df = match format {
        FileFormat::Parquet => {
            info!("Reading Parquet file using Polars");
            let lf = scan_parquet_file(filepath, chunksize)?;
            lf.collect()?
        }
        FileFormat::Ipc => {
            info!("Reading Arrow IPC / Feather file using Polars");
            let lf = scan_ipc_file(filepath, chunksize)?;
            lf.collect()?
        }
        FileFormat::Csv => {
            if let Some(chunk) = chunksize {
                info!("Using CSV reader with chunk/limit size={}", chunk);
            } else {
                info!("Reading CSV file using Polars");
            }
            read_csv_with_fallback(filepath, b',', chunksize)?
        }
        FileFormat::Tsv => {
            if let Some(chunk) = chunksize {
                info!("Using TSV reader with chunk/limit size={}", chunk);
            } else {
                info!("Reading TSV file using Polars");
            }
            read_csv_with_fallback(filepath, b'\t', chunksize)?
        }
        FileFormat::Excel => {
            info!("Reading Excel workbook using calamine");
            let mut df = load_excel(filepath)?;
            if let Some(chunk) = chunksize {
                df = df.head(Some(chunk));
            }
            df
        }
        FileFormat::Json => {
            info!("Reading JSON dataset");
            let mut df = load_json(filepath)?;
            if let Some(chunk) = chunksize {
                df = df.head(Some(chunk));
            }
            df
        }
        FileFormat::NdJson => {
            info!("Reading NDJSON dataset");
            let lf = scan_ndjson_file(filepath, chunksize)?;
            lf.collect()?
        }
    };

    info!("Loaded data with shape {:?}", df.shape());
    Ok(df)
}

fn scan_parquet_file(filepath: &Path, chunksize: Option<usize>) -> Result<LazyFrame> {
    let path_str = filepath
        .to_str()
        .ok_or_else(|| anyhow!("Invalid UTF-8 in path: {}", filepath.display()))?;
    let args = ScanArgsParquet::default();
    let mut lf = LazyFrame::scan_parquet(path_str.into(), args)
        .map_err(|e| anyhow!("Failed to scan Parquet file: {}", e))?;
    if let Some(n) = chunksize {
        lf = lf.limit(n as IdxSize);
    }
    Ok(lf)
}

fn scan_ipc_file(filepath: &Path, chunksize: Option<usize>) -> Result<LazyFrame> {
    let path_str = filepath
        .to_str()
        .ok_or_else(|| anyhow!("Invalid UTF-8 in path: {}", filepath.display()))?;
    let mut lf = LazyFrame::scan_ipc(path_str.into(), Default::default(), Default::default())
        .map_err(|e| anyhow!("Failed to scan Arrow IPC file: {}", e))?;
    if let Some(n) = chunksize {
        lf = lf.limit(n as IdxSize);
    }
    Ok(lf)
}

fn scan_csv_file(filepath: &Path, sep: u8, chunksize: Option<usize>) -> Result<LazyFrame> {
    let path_str = filepath
        .to_str()
        .ok_or_else(|| anyhow!("Invalid UTF-8 in path: {}", filepath.display()))?;
    let mut reader = LazyCsvReader::new(path_str.into())
        .with_has_header(true)
        .with_infer_schema_length(None)
        .map_parse_options(|opts| opts.with_separator(sep));

    if let Some(chunk) = chunksize {
        reader = reader.with_n_rows(Some(chunk));
    }

    reader
        .finish()
        .map_err(|e| anyhow!("Failed to lazily scan CSV file: {}", e))
}

fn scan_ndjson_file(filepath: &Path, chunksize: Option<usize>) -> Result<LazyFrame> {
    let path_str = filepath
        .to_str()
        .ok_or_else(|| anyhow!("Invalid UTF-8 in path: {}", filepath.display()))?;
    let mut reader = LazyJsonLineReader::new(path_str.into());
    if let Some(chunk) = chunksize {
        reader = reader.with_n_rows(Some(chunk));
    }
    reader
        .finish()
        .map_err(|e| anyhow!("Failed to scan NDJSON file: {}", e))
}

/// Robust CSV reader with automatic fallback for schema inference and parse anomalies
pub fn read_csv_with_fallback(
    filepath: &Path,
    sep: u8,
    chunksize: Option<usize>,
) -> Result<DataFrame> {
    // Attempt 1: Full table schema scan (infer_schema_length = None)
    let opts_full = CsvReadOptions::default()
        .with_has_header(true)
        .with_infer_schema_length(None)
        .with_n_rows(chunksize)
        .with_parse_options(polars::io::csv::read::CsvParseOptions::default().with_separator(sep));

    match opts_full.try_into_reader_with_file_path(Some(filepath.into())) {
        Ok(reader) => match reader.finish() {
            Ok(df) => return Ok(df),
            Err(e) => {
                warn!(
                    "Full-schema CSV parse encountered an error ({}); attempting with error tolerance...",
                    e
                );
            }
        },
        Err(e) => {
            warn!("Failed to configure full-schema CSV reader: {}", e);
        }
    }

    // Attempt 2: Full table scan with ignore_errors=true
    let opts_tolerant = CsvReadOptions::default()
        .with_has_header(true)
        .with_infer_schema_length(None)
        .with_ignore_errors(true)
        .with_n_rows(chunksize)
        .with_parse_options(polars::io::csv::read::CsvParseOptions::default().with_separator(sep));

    opts_tolerant
        .try_into_reader_with_file_path(Some(filepath.into()))
        .map_err(|e| anyhow!("Failed to configure tolerant CSV reader: {}", e))?
        .finish()
        .map_err(|e| anyhow!("Failed to read CSV file: {}", e))
}

/// Load an Excel file sheet into a Polars DataFrame
pub fn load_excel(filepath: &Path) -> Result<DataFrame> {
    load_excel_sheet(filepath, None)
}

pub fn load_excel_sheet(filepath: &Path, selected: Option<&str>) -> Result<DataFrame> {
    let mut workbook = open_workbook_auto(filepath)
        .map_err(|e| anyhow!("Failed to open Excel workbook: {}", e))?;

    let sheet_names = workbook.sheet_names().to_vec();
    if sheet_names.is_empty() {
        bail!("Excel workbook has no sheets");
    }

    let sheet_name = selected.unwrap_or(&sheet_names[0]);
    if !sheet_names.iter().any(|name| name == sheet_name) {
        bail!("Excel sheet not found: {sheet_name}");
    }
    info!("Reading first Excel sheet: '{}'", sheet_name);
    let range = workbook
        .worksheet_range(sheet_name)
        .map_err(|e| anyhow!("Failed to read worksheet '{}': {}", sheet_name, e))?;

    let rows: Vec<Vec<Data>> = range.rows().map(|r| r.to_vec()).collect();
    if rows.is_empty() {
        return Ok(DataFrame::default());
    }

    // First row is headers
    let header_row = &rows[0];
    let col_names: Vec<String> = header_row
        .iter()
        .enumerate()
        .map(|(i, cell)| match cell {
            Data::String(s) => s.trim().to_string(),
            Data::DateTime(dt) => format!("date_{}", dt),
            Data::Int(n) => format!("col_{}", n),
            Data::Float(f) => format!("col_{}", f),
            Data::Bool(b) => format!("col_{}", b),
            _ => format!("col_{}", i + 1),
        })
        .collect();

    let data_rows = &rows[1..];
    let num_rows = data_rows.len();

    let mut columns: Vec<Column> = Vec::new();

    for (col_idx, name) in col_names.iter().enumerate() {
        let cells: Vec<&Data> = data_rows
            .iter()
            .map(|row| row.get(col_idx).unwrap_or(&Data::Empty))
            .collect();

        let has_float = cells.iter().any(|c| matches!(c, Data::Float(_)));
        let has_int = cells.iter().any(|c| matches!(c, Data::Int(_)));
        let has_string = cells.iter().any(|c| matches!(c, Data::String(_)));
        let has_bool = cells.iter().any(|c| matches!(c, Data::Bool(_)));

        if has_string {
            let str_vals: Vec<Option<String>> = cells
                .iter()
                .map(|c| match c {
                    Data::String(s) => Some(s.clone()),
                    Data::Int(n) => Some(n.to_string()),
                    Data::Float(f) => Some(f.to_string()),
                    Data::Bool(b) => Some(b.to_string()),
                    Data::DateTime(d) => Some(d.to_string()),
                    _ => None,
                })
                .collect();
            let s = Series::new(name.as_str().into(), str_vals);
            columns.push(s.into());
        } else if has_float {
            let float_vals: Vec<Option<f64>> = cells
                .iter()
                .map(|c| match c {
                    Data::Float(f) => Some(*f),
                    Data::Int(n) => Some(*n as f64),
                    _ => None,
                })
                .collect();
            let s = Series::new(name.as_str().into(), float_vals);
            columns.push(s.into());
        } else if has_int {
            let int_vals: Vec<Option<i64>> = cells
                .iter()
                .map(|c| match c {
                    Data::Int(n) => Some(*n),
                    _ => None,
                })
                .collect();
            let s = Series::new(name.as_str().into(), int_vals);
            columns.push(s.into());
        } else if has_bool {
            let bool_vals: Vec<Option<bool>> = cells
                .iter()
                .map(|c| match c {
                    Data::Bool(b) => Some(*b),
                    _ => None,
                })
                .collect();
            let s = Series::new(name.as_str().into(), bool_vals);
            columns.push(s.into());
        } else {
            let str_vals: Vec<Option<String>> = cells
                .iter()
                .map(|c| match c {
                    Data::Empty => None,
                    other => Some(other.to_string()),
                })
                .collect();
            let s = Series::new(name.as_str().into(), str_vals);
            columns.push(s.into());
        }
    }

    DataFrame::new(num_rows, columns)
        .map_err(|e| anyhow!("Failed to construct DataFrame from Excel data: {}", e))
}

/// Load JSON into a Polars DataFrame (supports array of objects or column objects)
pub fn load_json(filepath: &Path) -> Result<DataFrame> {
    let file = File::open(filepath).map_err(|e| anyhow!("Failed to open JSON file: {}", e))?;
    let reader = BufReader::new(file);

    let json_val: serde_json::Value =
        serde_json::from_reader(reader).map_err(|e| anyhow!("Failed to parse JSON file: {}", e))?;

    match json_val {
        serde_json::Value::Array(records) => {
            if records.is_empty() {
                return Ok(DataFrame::default());
            }

            let mut keys: Vec<String> = Vec::new();
            for rec in &records {
                if let serde_json::Value::Object(map) = rec {
                    for k in map.keys() {
                        if !keys.contains(k) {
                            keys.push(k.clone());
                        }
                    }
                }
            }

            let num_rows = records.len();
            let mut columns = Vec::new();

            for key in &keys {
                let mut is_numeric = true;
                let mut is_bool = true;
                let mut all_null = true;

                for rec in &records {
                    if let serde_json::Value::Object(map) = rec {
                        if let Some(val) = map.get(key) {
                            if !val.is_null() {
                                all_null = false;
                                if !val.is_number() {
                                    is_numeric = false;
                                }
                                if !val.is_boolean() {
                                    is_bool = false;
                                }
                            }
                        }
                    }
                }

                if is_numeric && !all_null {
                    let vals: Vec<Option<f64>> = records
                        .iter()
                        .map(|rec| {
                            rec.as_object()
                                .and_then(|m| m.get(key))
                                .and_then(|v| v.as_f64())
                        })
                        .collect();
                    columns.push(Series::new(key.as_str().into(), vals).into());
                } else if is_bool && !all_null {
                    let vals: Vec<Option<bool>> = records
                        .iter()
                        .map(|rec| {
                            rec.as_object()
                                .and_then(|m| m.get(key))
                                .and_then(|v| v.as_bool())
                        })
                        .collect();
                    columns.push(Series::new(key.as_str().into(), vals).into());
                } else {
                    let vals: Vec<Option<String>> = records
                        .iter()
                        .map(|rec| {
                            rec.as_object().and_then(|m| m.get(key)).and_then(|v| {
                                if v.is_null() {
                                    None
                                } else if let Some(s) = v.as_str() {
                                    Some(s.to_string())
                                } else {
                                    Some(v.to_string())
                                }
                            })
                        })
                        .collect();
                    columns.push(Series::new(key.as_str().into(), vals).into());
                }
            }

            DataFrame::new(num_rows, columns)
                .map_err(|e| anyhow!("Failed to build DataFrame from JSON records: {}", e))
        }
        serde_json::Value::Object(map) => {
            let mut columns = Vec::new();
            let mut expected_len: Option<usize> = None;

            for (col_name, col_data) in map {
                if let serde_json::Value::Array(arr) = col_data {
                    let len = arr.len();
                    if let Some(exp) = expected_len {
                        if exp != len {
                            bail!("Mismatched array lengths in JSON object columns");
                        }
                    } else {
                        expected_len = Some(len);
                    }

                    let vals: Vec<Option<String>> = arr
                        .iter()
                        .map(|v| {
                            if v.is_null() {
                                None
                            } else if let Some(s) = v.as_str() {
                                Some(s.to_string())
                            } else {
                                Some(v.to_string())
                            }
                        })
                        .collect();
                    columns.push(Series::new(col_name.as_str().into(), vals).into());
                }
            }

            let height = expected_len.unwrap_or(0);
            DataFrame::new(height, columns)
                .map_err(|e| anyhow!("Failed to build DataFrame from column-oriented JSON: {}", e))
        }
        _ => bail!("JSON must be an array of objects or an object of arrays."),
    }
}

/// Explicit options never silently fall back to a tolerant parser.
pub fn load_data_with_options(
    path: &Path,
    limit: Option<usize>,
    options: Option<&crate::core::source_options::SourceReadOptions>,
) -> Result<DataFrame> {
    let Some(options) = options else {
        return load_data(path, limit);
    };
    options.validate()?;
    match FileFormat::detect(path) {
        Some(FileFormat::Csv | FileFormat::Tsv) => {
            if options.sheet.is_some() {
                bail!("Sheet selection requires Excel");
            }
            let separator =
                options.separator(if FileFormat::detect(path) == Some(FileFormat::Tsv) {
                    b'\t'
                } else {
                    b','
                });
            CsvReadOptions::default()
                .with_has_header(true)
                .with_infer_schema_length(None)
                .with_n_rows(limit)
                .with_ignore_errors(options.tolerant())
                .with_parse_options(
                    polars::io::csv::read::CsvParseOptions::default().with_separator(separator),
                )
                .try_into_reader_with_file_path(Some(path.into()))?
                .finish()
                .map_err(Into::into)
        }
        Some(FileFormat::Excel) => {
            if options.separator.is_some() {
                bail!("Separator is only supported for CSV/TSV");
            }
            let frame = load_excel_sheet(path, options.sheet.as_deref())?;
            Ok(if let Some(n) = limit {
                frame.head(Some(n))
            } else {
                frame
            })
        }
        _ => {
            if options.sheet.is_some() || options.separator.is_some() {
                bail!("Read options do not match the source format");
            }
            load_data(path, limit)
        }
    }
}
