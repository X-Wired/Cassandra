use anyhow::{Result, anyhow, bail};
use polars::prelude::*;
use std::fs::{File, create_dir_all};
use std::path::Path;

/// High-speed sink for writing datasets to disk (Parquet, CSV, IPC)
pub struct SinkEngine;

impl SinkEngine {
    /// Write DataFrame to a Parquet file with Snappy/Zstd compression
    pub fn write_parquet(df: &mut DataFrame, output_path: &Path) -> Result<()> {
        Self::write_parquet_with_compression(df, output_path, "snappy")
    }

    pub fn write_parquet_with_compression(
        df: &mut DataFrame,
        output_path: &Path,
        compression: &str,
    ) -> Result<()> {
        if let Some(parent) = output_path.parent() {
            create_dir_all(parent)?;
        }
        let file = File::create(output_path).map_err(|e| {
            anyhow!(
                "Failed to create Parquet file {}: {}",
                output_path.display(),
                e
            )
        })?;

        let compression = match compression.to_ascii_lowercase().as_str() {
            "snappy" => ParquetCompression::Snappy,
            "zstd" => ParquetCompression::Zstd(None),
            "uncompressed" | "none" => ParquetCompression::Uncompressed,
            other => bail!(
                "Unsupported Parquet compression '{other}'; use snappy, zstd, or uncompressed"
            ),
        };
        ParquetWriter::new(file)
            .with_compression(compression)
            .finish(df)
            .map_err(|e| anyhow!("Failed to write Parquet data: {}", e))?;

        Ok(())
    }

    pub fn write_partitioned_parquet(
        df: &DataFrame,
        output_dir: &Path,
        partition_columns: &[String],
        compression: &str,
    ) -> Result<usize> {
        if partition_columns.is_empty() {
            let mut copy = df.clone();
            Self::write_parquet_with_compression(
                &mut copy,
                &output_dir.join("part-00000.parquet"),
                compression,
            )?;
            return Ok(1);
        }
        for column in partition_columns {
            df.column(column)?;
        }
        create_dir_all(output_dir)?;
        let groups = df.partition_by(partition_columns, true)?;
        for (index, mut group) in groups.into_iter().enumerate() {
            let mut dir = output_dir.to_path_buf();
            for column in partition_columns {
                let value = group.column(column)?.get(0)?;
                let value = match value {
                    AnyValue::Null => "null".to_owned(),
                    AnyValue::String(value) => value.to_string(),
                    AnyValue::StringOwned(value) => value.to_string(),
                    value => value.to_string(),
                };
                dir.push(format!(
                    "{}={}",
                    path_component(column),
                    path_component(&value)
                ));
            }
            Self::write_parquet_with_compression(
                &mut group,
                &dir.join(format!("part-{index:05}.parquet")),
                compression,
            )?;
        }
        Ok(groups_count(df, partition_columns)?)
    }

    /// Write DataFrame to an Arrow IPC / Feather file
    pub fn write_ipc(df: &mut DataFrame, output_path: &Path) -> Result<()> {
        if let Some(parent) = output_path.parent() {
            create_dir_all(parent)?;
        }
        let file = File::create(output_path).map_err(|e| {
            anyhow!(
                "Failed to create Arrow IPC file {}: {}",
                output_path.display(),
                e
            )
        })?;

        IpcWriter::new(file)
            .finish(df)
            .map_err(|e| anyhow!("Failed to write IPC data: {}", e))?;

        Ok(())
    }

    /// Write DataFrame to a CSV file
    pub fn write_csv(df: &mut DataFrame, output_path: &Path) -> Result<()> {
        if let Some(parent) = output_path.parent() {
            create_dir_all(parent)?;
        }
        let file = File::create(output_path)
            .map_err(|e| anyhow!("Failed to create CSV file {}: {}", output_path.display(), e))?;

        CsvWriter::new(file)
            .finish(df)
            .map_err(|e| anyhow!("Failed to write CSV data: {}", e))?;

        Ok(())
    }
}

fn path_component(value: &str) -> String {
    value.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|', '='], "_")
}

fn groups_count(df: &DataFrame, partition_columns: &[String]) -> Result<usize> {
    Ok(df
        .select(partition_columns)?
        .unique::<Vec<String>, String>(None, UniqueKeepStrategy::First, None)?
        .height())
}
