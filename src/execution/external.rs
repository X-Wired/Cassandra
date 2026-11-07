//! Bounded sorted runs for exact global statistics and first-occurrence selection.
use super::*;
use std::{
    cmp::Reverse,
    collections::BinaryHeap,
    fs::File,
    io::{BufReader, BufWriter, Read, Write},
};

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Record {
    pub key: Vec<u8>,
    pub ordinal: u64,
}
pub struct SortedReader {
    reader: BufReader<File>,
}
impl SortedReader {
    pub fn open(path: &Path) -> Result<Self> {
        Ok(Self {
            reader: BufReader::new(File::open(path)?),
        })
    }
    pub fn next_record(&mut self) -> Result<Option<Record>> {
        let mut first = [0u8; 1];
        if self.reader.read(&mut first)? == 0 {
            return Ok(None);
        }
        let mut rest = [0u8; 3];
        self.reader.read_exact(&mut rest)?;
        let len = u32::from_le_bytes([first[0], rest[0], rest[1], rest[2]]) as usize;
        if len > 64 * 1024 * 1024 {
            bail!("Invalid external sort record length");
        }
        let mut key = vec![0u8; len];
        self.reader.read_exact(&mut key)?;
        let mut index = [0u8; 8];
        self.reader.read_exact(&mut index)?;
        Ok(Some(Record {
            key,
            ordinal: u64::from_le_bytes(index),
        }))
    }
}
fn write_record(out: &mut impl Write, r: &Record) -> Result<()> {
    out.write_all(&u32::try_from(r.key.len())?.to_le_bytes())?;
    out.write_all(&r.key)?;
    out.write_all(&r.ordinal.to_le_bytes())?;
    Ok(())
}

pub struct Sorter {
    buffer: Vec<Record>,
    bytes: usize,
    runs: Vec<(u32, PathBuf)>,
    ctx: ExecutionContext,
}
impl Sorter {
    pub fn new(ctx: &ExecutionContext) -> Self {
        Self {
            buffer: vec![],
            bytes: 0,
            runs: vec![],
            ctx: ctx.clone(),
        }
    }
    pub fn push(&mut self, key: Vec<u8>, ordinal: u64) -> Result<()> {
        if key.len() as u64 > self.ctx.limits.memory_bytes / 64 {
            bail!(ExecutionError::ResourceLimit(
                "Individual sort key exceeds memory budget".into()
            ));
        }
        self.bytes += key.len() + 32;
        self.buffer.push(Record { key, ordinal });
        if self.bytes >= self.ctx.limits.memory_bytes as usize / 8
            || self.buffer.len() >= self.ctx.options.batch_rows
        {
            self.flush()?;
        }
        Ok(())
    }
    fn flush(&mut self) -> Result<()> {
        if self.buffer.is_empty() {
            return Ok(());
        }
        self.ctx.check()?;
        self.buffer.sort_unstable();
        let path = self.ctx.workspace.file("run");
        let mut out = BufWriter::new(File::create(&path)?);
        for r in self.buffer.drain(..) {
            write_record(&mut out, &r)?;
        }
        out.flush()?;
        drop(out);
        self.ctx
            .workspace
            .external_runs
            .fetch_add(1, Ordering::Relaxed);
        self.ctx
            .workspace
            .external_sort_bytes
            .fetch_add(fs::metadata(&path)?.len(), Ordering::Relaxed);
        self.bytes = 0;
        self.runs.push((0, path));
        self.ctx.check()?;
        // Equal-sized tiers avoid repeatedly rewriting one ever-growing run.
        while let Some((level, _)) = self.runs.last() {
            let level = *level;
            let count = self
                .runs
                .iter()
                .rev()
                .take_while(|(tier, _)| *tier == level)
                .count();
            if count < 32 {
                break;
            }
            let paths = self
                .runs
                .split_off(self.runs.len() - 32)
                .into_iter()
                .map(|(_, path)| path)
                .collect::<Vec<_>>();
            let path = merge(&paths, &self.ctx)?;
            self.runs.push((level + 1, path));
        }
        Ok(())
    }
    pub fn finish(mut self) -> Result<PathBuf> {
        self.flush()?;
        if self.runs.is_empty() {
            let p = self.ctx.workspace.file("run");
            File::create(&p)?;
            Ok(p)
        } else if self.runs.len() == 1 {
            Ok(self.runs.remove(0).1)
        } else {
            let mut paths = self
                .runs
                .into_iter()
                .map(|(_, path)| path)
                .collect::<Vec<_>>();
            while paths.len() > 32 {
                paths = paths
                    .chunks(32)
                    .map(|group| merge(group, &self.ctx))
                    .collect::<Result<Vec<_>>>()?;
            }
            merge(&paths, &self.ctx)
        }
    }
}
fn merge(paths: &[PathBuf], ctx: &ExecutionContext) -> Result<PathBuf> {
    let mut readers = paths
        .iter()
        .map(|p| SortedReader::open(p))
        .collect::<Result<Vec<_>>>()?;
    let mut heap = BinaryHeap::<Reverse<(Record, usize)>>::new();
    for (i, r) in readers.iter_mut().enumerate() {
        if let Some(v) = r.next_record()? {
            heap.push(Reverse((v, i)));
        }
    }
    let path = ctx.workspace.file("run");
    let mut out = BufWriter::new(File::create(&path)?);
    let mut n = 0;
    while let Some(Reverse((r, i))) = heap.pop() {
        write_record(&mut out, &r)?;
        if let Some(v) = readers[i].next_record()? {
            heap.push(Reverse((v, i)));
        }
        n += 1;
        if n % ctx.options.batch_rows == 0 {
            out.flush()?;
            ctx.check()?;
        }
    }
    out.flush()?;
    drop(readers);
    for p in paths {
        fs::remove_file(p)?;
    }
    ctx.check()?;
    Ok(path)
}

/// Canonical equality keys: values are length-delimited, signed zero and NaNs
/// follow Polars grouping equality, and nulls remain distinct from text "null".
pub fn value_key(value: AnyValue<'_>) -> Result<Vec<u8>> {
    let mut out = vec![];
    match value {
        AnyValue::Null => out.push(0),
        AnyValue::Boolean(v) => out.extend([1, u8::from(v)]),
        AnyValue::Int8(v) => {
            out.push(2);
            out.extend((v as i64).to_be_bytes());
        }
        AnyValue::Int16(v) => {
            out.push(2);
            out.extend((v as i64).to_be_bytes());
        }
        AnyValue::Int32(v) => {
            out.push(2);
            out.extend((v as i64).to_be_bytes());
        }
        AnyValue::Int64(v) => {
            out.push(2);
            out.extend(v.to_be_bytes());
        }
        AnyValue::UInt8(v) => {
            out.push(3);
            out.extend((v as u64).to_be_bytes());
        }
        AnyValue::UInt16(v) => {
            out.push(3);
            out.extend((v as u64).to_be_bytes());
        }
        AnyValue::UInt32(v) => {
            out.push(3);
            out.extend((v as u64).to_be_bytes());
        }
        AnyValue::UInt64(v) => {
            out.push(3);
            out.extend(v.to_be_bytes());
        }
        AnyValue::UInt128(v) => {
            out.push(8);
            out.extend(v.to_be_bytes());
        }
        AnyValue::Int128(v) => {
            out.push(9);
            out.extend(v.to_be_bytes());
        }
        value @ AnyValue::Float16(_) => {
            return value_key(
                value
                    .strict_cast(&DataType::Float64)
                    .context("Cannot cast Float16 equality key")?,
            );
        }
        AnyValue::Float32(v) => return value_key(AnyValue::Float64(v as f64)),
        AnyValue::Float64(v) => {
            out.push(4);
            let v = if v == 0.0 {
                0.0
            } else if v.is_nan() {
                f64::NAN
            } else {
                v
            };
            out.extend(v.to_bits().to_be_bytes());
        }
        AnyValue::String(s) => {
            out.push(5);
            out.extend(s.as_bytes());
        }
        AnyValue::StringOwned(s) => {
            out.push(5);
            out.extend(s.as_bytes());
        }
        value @ (AnyValue::Categorical(..)
        | AnyValue::CategoricalOwned(..)
        | AnyValue::Enum(..)
        | AnyValue::EnumOwned(..)) => {
            out.push(5);
            out.extend(value.str_value().as_bytes());
        }
        AnyValue::Binary(b) => {
            out.push(6);
            out.extend(b);
        }
        AnyValue::BinaryOwned(b) => {
            out.push(6);
            out.extend(b);
        }
        AnyValue::List(series) => {
            out.push(7);
            for i in 0..series.len() {
                let k = value_key(series.get(i)?)?;
                out.extend((k.len() as u64).to_be_bytes());
                out.extend(k);
            }
        }
        other => {
            let dtype = other.dtype();
            let physical = dtype.to_physical();
            if dtype != physical {
                let value = other
                    .strict_cast(&physical)
                    .context("Cannot cast physical equality key")?;
                out.push(10);
                out.extend(value_key(value)?);
            } else {
                bail!(ExecutionError::Unsupported(format!(
                    "External equality key for {dtype:?}"
                )));
            }
        }
    }
    Ok(out)
}
pub fn keys(plan: LazyFrame, columns: &[String], ctx: &ExecutionContext) -> Result<(PathBuf, u64)> {
    let plan = if columns.is_empty() {
        plan
    } else {
        plan.select(columns.iter().map(col).collect::<Vec<_>>())
    };
    let columns = columns.to_vec();
    let (sorter, n) = fold_batches(plan, ctx, (Sorter::new(ctx), 0u64), move |state, df| {
        for i in 0..df.height() {
            let mut key = vec![];
            for name in &columns {
                let part = value_key(df.column(name)?.get(i)?)?;
                key.extend((part.len() as u64).to_be_bytes());
                key.extend(part);
            }
            state.0.push(key, state.1)?;
            state.1 += 1;
        }
        Ok(())
    })?;
    Ok((sorter.finish()?, n))
}
pub fn unique_count(plan: LazyFrame, columns: &[String], ctx: &ExecutionContext) -> Result<u64> {
    let (path, _) = keys(plan, columns, ctx)?;
    let mut reader = SortedReader::open(&path)?;
    let mut previous = None;
    let mut count = 0;
    while let Some(record) = reader.next_record()? {
        if previous.as_ref() != Some(&record.key) {
            count += 1;
            previous = Some(record.key);
        }
        if count % ctx.options.batch_rows as u64 == 0 {
            ctx.check()?;
        }
    }
    drop(reader);
    fs::remove_file(path)?;
    Ok(count)
}

pub fn deduplicate(
    plan: LazyFrame,
    columns: &[String],
    ctx: &ExecutionContext,
) -> Result<LazyFrame> {
    let mut schema_plan = plan.clone();
    let schema = schema_plan.collect_schema()?;
    let columns = if columns.is_empty() {
        schema
            .iter_names()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
    } else {
        columns.to_vec()
    };
    let (path, _) = keys(plan.clone(), &columns, ctx)?;
    let mut reader = SortedReader::open(&path)?;
    let mut previous = None;
    let mut selection = Sorter::new(ctx);
    while let Some(record) = reader.next_record()? {
        if previous.as_ref() != Some(&record.key) {
            selection.push(record.ordinal.to_be_bytes().to_vec(), record.ordinal)?;
            previous = Some(record.key);
        }
    }
    drop(reader);
    fs::remove_file(path)?;
    let selected = selection.finish()?;
    let mut selected = SortedReader::open(&selected)?;
    let first = selected.next_record()?;
    let output = ctx.workspace.file("parquet");
    let writer = ParquetWriter::new(File::create(&output)?).batched(&schema)?;
    let (writer, _, _, _) = fold_batches(plan, ctx, (writer, selected, first, 0u64), |s, df| {
        let mut indices = vec![];
        for i in 0..df.height() {
            if s.2.as_ref().is_some_and(|r| r.ordinal == s.3 + i as u64) {
                indices.push(i as IdxSize);
                s.2 = s.1.next_record()?;
            }
        }
        if !indices.is_empty() {
            s.0.write_batch(&df.take(&IdxCa::from_vec("".into(), indices))?)?;
        }
        s.3 += df.height() as u64;
        Ok(())
    })?;
    writer.finish()?;
    crate::core::loader::scan_file(&output, None)
}

pub fn numeric_quantiles(
    plan: LazyFrame,
    column: &str,
    quantiles: &[f64],
    ctx: &ExecutionContext,
) -> Result<Vec<Option<f64>>> {
    let column = column.to_owned();
    let plan = plan.select([col(&column).cast(DataType::Float64)]);
    let (sorter, n) = fold_batches(plan, ctx, (Sorter::new(ctx), 0u64), move |s, df| {
        for v in df.column(&column)?.f64()?.iter().flatten() {
            let bits = v.to_bits();
            let ordered = if bits >> 63 == 1 {
                !bits
            } else {
                bits ^ (1 << 63)
            };
            s.0.push(ordered.to_be_bytes().to_vec(), s.1)?;
            s.1 += 1;
        }
        Ok(())
    })?;
    let path = sorter.finish()?;
    if n == 0 {
        return Ok(vec![None; quantiles.len()]);
    }
    let positions = quantiles
        .iter()
        .map(|q| q * (n - 1) as f64)
        .collect::<Vec<_>>();
    let mut bounds = vec![(0.0, 0.0); quantiles.len()];
    let mut reader = SortedReader::open(&path)?;
    let mut i = 0u64;
    while let Some(r) = reader.next_record()? {
        let ordered = u64::from_be_bytes(r.key.as_slice().try_into()?);
        let bits = if ordered >> 63 == 1 {
            ordered ^ (1 << 63)
        } else {
            !ordered
        };
        let v = f64::from_bits(bits);
        for (j, p) in positions.iter().enumerate() {
            if i == p.floor() as u64 {
                bounds[j].0 = v;
            }
            if i == p.ceil() as u64 {
                bounds[j].1 = v;
            }
        }
        i += 1;
        if i.is_multiple_of(ctx.options.batch_rows as u64) {
            ctx.check()?;
        }
    }
    drop(reader);
    fs::remove_file(path)?;
    Ok(bounds
        .into_iter()
        .zip(positions)
        .map(|((lo, hi), p)| {
            Some(if lo == hi {
                lo
            } else {
                lo + (hi - lo) * p.fract()
            })
        })
        .collect())
}

pub fn mode(
    plan: LazyFrame,
    column: &str,
    ctx: &ExecutionContext,
) -> Result<Option<AnyValue<'static>>> {
    let (path, _) = keys(
        plan.clone().select([col(column)]),
        &[column.to_owned()],
        ctx,
    )?;
    let mut reader = SortedReader::open(&path)?;
    let mut previous = None;
    let mut count = 0u64;
    let mut first = 0u64;
    let mut best = (0u64, u64::MAX);
    while let Some(r) = reader.next_record()? {
        if previous.as_ref() != Some(&r.key) {
            if count > best.0 || (count == best.0 && first < best.1) {
                best = (count, first);
            }
            previous = Some(r.key);
            count = 0;
            first = r.ordinal;
        }
        count += 1;
    }
    if count > best.0 || (count == best.0 && first < best.1) {
        best = (count, first);
    }
    drop(reader);
    fs::remove_file(path)?;
    if best.0 == 0 {
        return Ok(None);
    }
    let df = plan
        .slice(best.1 as i64, 1)
        .collect_with_engine(Engine::Streaming)?
        .unwrap_single();
    Ok(Some(df.column(column)?.get(0)?.into_static()))
}

/// Exact top frequencies with bounded sorted runs instead of a full-cardinality map.
pub fn top_frequencies(
    plan: LazyFrame,
    column: &str,
    limit: usize,
    ctx: &ExecutionContext,
) -> Result<(usize, Vec<(String, usize)>)> {
    let name = column.to_owned();
    let (sorter, _) = fold_batches(
        plan.select([col(column)]),
        ctx,
        (Sorter::new(ctx), 0u64),
        move |state, frame| {
            for index in 0..frame.height() {
                let value = frame.column(&name)?.get(index)?;
                if !value.is_null() {
                    state.0.push(value.to_string().into_bytes(), state.1)?;
                    state.1 += 1;
                }
            }
            Ok(())
        },
    )?;
    let path = sorter.finish()?;
    let mut reader = SortedReader::open(&path)?;
    let (mut previous, mut count, mut unique) = (None::<Vec<u8>>, 0usize, 0usize);
    let mut top = Vec::new();
    let keep = |key: Vec<u8>, count: usize, top: &mut Vec<(String, usize)>| -> Result<()> {
        top.push((String::from_utf8(key)?, count));
        top.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        top.truncate(limit);
        Ok(())
    };
    let mut seen = 0usize;
    while let Some(record) = reader.next_record()? {
        if previous.as_ref() != Some(&record.key) {
            if let Some(key) = previous.take() {
                keep(key, count, &mut top)?;
                unique += 1;
            }
            previous = Some(record.key);
            count = 0;
        }
        count += 1;
        seen += 1;
        if seen.is_multiple_of(ctx.options.batch_rows) {
            ctx.check()?;
        }
    }
    if let Some(key) = previous {
        keep(key, count, &mut top)?;
        unique += 1;
    }
    drop(reader);
    fs::remove_file(path)?;
    Ok((unique, top))
}
