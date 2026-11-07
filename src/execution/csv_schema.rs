//! Full-file schema inference with bounded record windows. Polars 0.55's
//! infer_schema_length=None retains all input lines, so do not use it on the
//! final streaming scan. Each window still uses Polars' own CSV parser/types.
use super::*;
use std::{
    fs::File,
    io::{BufRead, BufReader, Cursor},
};

fn record(reader: &mut impl BufRead, limit: usize) -> Result<Option<Vec<u8>>> {
    let mut out = Vec::new();
    let mut quoted = false;
    loop {
        let bytes = reader.fill_buf()?;
        if bytes.is_empty() {
            if quoted {
                bail!("CSV contains an unterminated quoted record");
            }
            return Ok((!out.is_empty()).then_some(out));
        }
        let mut end = bytes.len();
        let mut complete = false;
        for i in memchr::memchr2_iter(b'"', b'\n', bytes) {
            if bytes[i] == b'"' {
                quoted = !quoted;
            }
            if bytes[i] == b'\n' && !quoted {
                end = i + 1;
                complete = true;
                break;
            }
        }
        if out.len().saturating_add(end) > limit {
            bail!(ExecutionError::ResourceLimit(
                "CSV logical record exceeds inference memory budget".into()
            ));
        }
        out.extend_from_slice(&bytes[..end]);
        reader.consume(end);
        if complete {
            return Ok(Some(out));
        }
    }
}
fn combine(left: Option<DataType>, right: &DataType) -> DataType {
    match left {
        None => right.clone(),
        Some(ref a) if a == right => right.clone(),
        Some(a)
            if matches!(a, DataType::Int64 | DataType::Int128 | DataType::Float64)
                && matches!(
                    right,
                    DataType::Int64 | DataType::Int128 | DataType::Float64
                ) =>
        {
            if a == DataType::Float64 || *right == DataType::Float64 {
                DataType::Float64
            } else {
                DataType::Int128
            }
        }
        _ => DataType::String,
    }
}

fn infer_with_options(
    path: &Path,
    separator: u8,
    ctx: &ExecutionContext,
    tolerant: bool,
) -> Result<Schema> {
    let mut input = BufReader::with_capacity(1024 * 1024, File::open(path)?);
    let limit = usize::try_from((ctx.limits.memory_bytes / 8).min(64 * 1024 * 1024))?.max(1);
    let header = loop {
        let row = record(&mut input, limit)?.context("Empty CSV input")?;
        if row.iter().all(|b| matches!(b, b'\r' | b'\n')) {
            continue;
        }
        break row;
    };
    let mut window = header.clone();
    let mut names = Vec::<PlSmallStr>::new();
    let mut types = Vec::<Option<DataType>>::new();
    let mut window_rows = 0usize;
    let target = limit.min(8 * 1024 * 1024);
    fn consume(
        bytes: Vec<u8>,
        separator: u8,
        names: &mut Vec<PlSmallStr>,
        types: &mut Vec<Option<DataType>>,
        tolerant: bool,
    ) -> Result<()> {
        let frame = CsvReadOptions::default()
            .with_has_header(true)
            .with_ignore_errors(tolerant)
            .with_infer_schema_length(None)
            .with_parse_options(CsvParseOptions::default().with_separator(separator))
            .into_reader_with_file_handle(Cursor::new(bytes))
            .finish()?;
        if names.is_empty() {
            *names = frame.get_column_names_owned();
            types.resize(names.len(), None);
        }
        if frame.width() != names.len() {
            bail!("CSV column count changed during inference");
        }
        for (i, column) in frame.columns().iter().enumerate() {
            if column.len() > column.null_count() {
                types[i] = Some(combine(types[i].take(), column.dtype()));
            }
        }
        Ok(())
    }
    while let Some(row) = record(&mut input, limit)? {
        if window_rows.is_multiple_of(4096) {
            ctx.check()?;
        }
        window.extend_from_slice(&row);
        window_rows += 1;
        if window.len() >= target || window_rows >= DEFAULT_BATCH_ROWS {
            consume(
                std::mem::replace(&mut window, header.clone()),
                separator,
                &mut names,
                &mut types,
                tolerant,
            )?;
            window_rows = 0;
        }
    }
    if window_rows > 0 || names.is_empty() {
        consume(window, separator, &mut names, &mut types, tolerant)?;
    }
    Ok(names
        .into_iter()
        .zip(
            types
                .into_iter()
                .map(|dtype| dtype.unwrap_or(DataType::String)),
        )
        .collect())
}

/// Normalize bounded CSV record windows with the single inferred schema. This
/// also avoids retaining an mmap of the entire raw file in the streaming CSV
/// reader; downstream plans still use the shared lazy Parquet scanner.
pub fn prepare_with_options(
    path: &Path,
    separator: u8,
    ctx: &ExecutionContext,
    tolerant: bool,
) -> Result<LazyFrame> {
    let schema = Arc::new(infer_with_options(path, separator, ctx, tolerant)?);
    let mut input = BufReader::with_capacity(1024 * 1024, File::open(path)?);
    let limit = usize::try_from((ctx.limits.memory_bytes / 8).min(64 * 1024 * 1024))?.max(1);
    let header = loop {
        let row = record(&mut input, limit)?.context("Empty CSV input")?;
        if row.iter().all(|b| matches!(b, b'\r' | b'\n')) {
            continue;
        }
        break row;
    };
    let output = ctx.workspace.file("parquet");
    let mut writer = ParquetWriter::new(File::create(&output)?)
        .with_compression(ParquetCompression::Zstd(None))
        .set_parallel(false)
        .batched(&schema)?;
    let mut window = header.clone();
    let mut rows = 0usize;
    let target = limit.min(8 * 1024 * 1024);
    let mut write = |bytes: Vec<u8>| -> Result<()> {
        ctx.check()?;
        let frame = CsvReadOptions::default()
            .with_has_header(true)
            .with_ignore_errors(tolerant)
            .with_schema(Some(schema.clone()))
            .with_infer_schema_length(Some(0))
            .with_parse_options(CsvParseOptions::default().with_separator(separator))
            .into_reader_with_file_handle(Cursor::new(bytes))
            .finish()?;
        writer.write_batch(&frame)?;
        Ok(())
    };
    while let Some(row) = record(&mut input, limit)? {
        window.extend_from_slice(&row);
        rows += 1;
        if window.len() >= target || rows >= ctx.options.batch_rows {
            write(std::mem::replace(&mut window, header.clone()))?;
            rows = 0;
        }
    }
    if rows > 0 {
        write(window)?;
    }
    drop(write);
    writer.finish()?;
    drop(writer);
    ctx.check()?;
    crate::core::loader::scan_file(&output, None)
}

#[cfg(test)]
pub fn infer(path: &Path, separator: u8, ctx: &ExecutionContext) -> Result<Schema> {
    infer_with_options(path, separator, ctx, false)
}
