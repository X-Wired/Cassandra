//! Incremental normalization preserves one schema across all emitted batches.
use super::*;
use crate::core::{formats::FileFormat, loader::scan_file};
use calamine::{Data, Reader, Xlsb, Xlsx, open_workbook};
use serde::de::{DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader, BufWriter, Write},
};

pub fn expanded_bytes(path: &Path) -> Result<u64> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "xlsx" | "xlsm" | "xlsb") {
        let mut zip = ::zip::ZipArchive::new(File::open(path)?)?;
        let mut total = 0u64;
        for i in 0..zip.len() {
            total = total.saturating_add(zip.by_index(i)?.size());
        }
        return Ok(total);
    }
    if FileFormat::detect(path) == Some(FileFormat::Parquet) {
        let mut reader = ParquetReader::new(File::open(path)?);
        let meta = reader.get_metadata()?;
        return Ok(meta
            .row_groups
            .iter()
            .map(|g| g.total_byte_size() as u64)
            .sum());
    }
    Ok(fs::metadata(path)?.len())
}

pub fn prepare(path: &Path, ctx: &ExecutionContext) -> Result<LazyFrame> {
    prepare_with_options(
        path,
        ctx,
        ctx.options
            .source_options
            .get(path)
            .or_else(|| ctx.options.source_options.get(Path::new("*"))),
    )
}

pub fn prepare_with_options(
    path: &Path,
    ctx: &ExecutionContext,
    options: Option<&crate::core::source_options::SourceReadOptions>,
) -> Result<LazyFrame> {
    let path = ctx
        .options
        .source_snapshots
        .get(path)
        .map_or(path, |p| p.as_path());
    if let Some(options) = options {
        options.validate()?;
    }
    ctx.check()?;
    let fingerprint = SourceFingerprint::read(path)?;
    let format = FileFormat::detect(path).context("Unrecognized dataset format")?;
    if let Some(o) = options {
        if o.sheet.is_some() && format != FileFormat::Excel {
            bail!("Sheet selection requires Excel");
        }
        if o.separator.is_some() && !matches!(format, FileFormat::Csv | FileFormat::Tsv) {
            bail!("Separator requires CSV/TSV");
        }
    }
    if path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("xls"))
        && fingerprint.bytes > LARGE_FILE_BYTES
    {
        bail!(ExecutionError::Unsupported(
            "Large .xls workbooks require conversion to XLSX or Parquet".into()
        ));
    }
    if ctx.options.mode == ExecutionMode::InMemory {
        let data =
            crate::core::loader::load_data_with_options(path, ctx.options.row_limit, options)?;
        fingerprint.verify()?;
        return Ok(data.lazy());
    }
    let mut plan = match format {
        FileFormat::Json => normalize_json(path, ctx)?,
        FileFormat::Excel => normalize_excel(path, ctx, options.and_then(|o| o.sheet.as_deref()))?,
        FileFormat::Csv | FileFormat::Tsv => {
            let separator = if format == FileFormat::Tsv {
                b'\t'
            } else {
                b','
            };
            super::csv_schema::prepare_with_options(
                path,
                options.map_or(separator, |o| o.separator(separator)),
                ctx,
                options.is_some_and(|o| o.tolerant()),
            )?
        }
        FileFormat::NdJson => {
            // The lazy reader's full-file inference maps the entire source.
            // Infer through a bounded reader, then give its single schema to the scan.
            let mut input = BufReader::with_capacity(1024 * 1024, File::open(path)?);
            let schema = anyhow::Context::context(
                polars::io::ndjson::infer_schema(&mut input, None),
                "Inferring the complete NDJSON schema from uncompressed records",
            )?;
            ctx.check()?;
            LazyJsonLineReader::new(path.to_str().context("Invalid UTF-8 source path")?.into())
                .with_schema(Some(Arc::new(schema)))
                .finish()?
        }
        _ => scan_file(path, None)?,
    };
    fingerprint.verify()?;
    if let Some(limit) = ctx.options.row_limit {
        plan =
            plan.limit(IdxSize::try_from(limit).context("Row limit exceeds Polars index range")?);
    }
    Ok(plan)
}

#[derive(Default, Clone)]
struct TypeInfo {
    numeric: bool,
    boolean: bool,
    any: bool,
    integer: bool,
    float: bool,
    text: bool,
    bool_value: bool,
}
impl TypeInfo {
    fn new() -> Self {
        Self {
            numeric: true,
            boolean: true,
            ..Self::default()
        }
    }
    fn observe(&mut self, v: &Value) {
        if v.is_null() {
            return;
        }
        self.any = true;
        self.numeric &= v.is_number();
        self.boolean &= v.is_boolean();
        self.integer |= v.is_i64() || v.is_u64();
        self.float |= v.is_f64();
        self.text |= v.is_string();
        self.bool_value |= v.is_boolean();
    }
    fn dtype(&self, excel: bool, strings: bool) -> DataType {
        if strings {
            DataType::String
        } else if excel {
            if self.text {
                DataType::String
            } else if self.float {
                DataType::Float64
            } else if self.integer {
                DataType::Int64
            } else if self.bool_value {
                DataType::Boolean
            } else {
                DataType::String
            }
        } else if self.numeric && self.any {
            DataType::Float64
        } else if self.boolean && self.any {
            DataType::Boolean
        } else {
            DataType::String
        }
    }
}
struct Normalizer {
    path: PathBuf,
    writer: BufWriter<File>,
    names: Vec<String>,
    types: BTreeMap<String, TypeInfo>,
    excel: bool,
    strings: bool,
    rows: u64,
    ctx: ExecutionContext,
}
impl Normalizer {
    fn new(ctx: &ExecutionContext, excel: bool, strings: bool) -> Result<Self> {
        let path = ctx.workspace.file("rows");
        Ok(Self {
            writer: BufWriter::new(File::create(&path)?),
            path,
            names: vec![],
            types: BTreeMap::new(),
            excel,
            strings,
            rows: 0,
            ctx: ctx.clone(),
        })
    }
    fn row(&mut self, map: Map<String, Value>) -> Result<()> {
        for (k, v) in &map {
            if !self.types.contains_key(k) {
                self.names.push(k.clone());
                self.types.insert(k.clone(), TypeInfo::new());
            }
            self.types
                .get_mut(k)
                .context("Column type missing")?
                .observe(v);
        }
        serde_json::to_writer(&mut self.writer, &map)?;
        self.writer.write_all(b"\n")?;
        self.rows += 1;
        if self.rows.is_multiple_of(self.ctx.options.batch_rows as u64) {
            self.writer.flush()?;
            self.ctx.check()?;
        }
        Ok(())
    }
    fn finish(mut self) -> Result<LazyFrame> {
        self.writer.flush()?;
        drop(self.writer);
        self.ctx.check()?;
        let schema: Schema = self
            .names
            .iter()
            .map(|name| {
                (
                    name.clone().into(),
                    self.types[name].dtype(self.excel, self.strings),
                )
            })
            .collect();
        let path = self.ctx.workspace.file("parquet");
        let mut writer = ParquetWriter::new(File::create(&path)?)
            .with_compression(ParquetCompression::Zstd(None))
            .batched(&schema)?;
        let mut rows = Vec::new();
        let mut bytes = 0usize;
        for line in BufReader::new(File::open(&self.path)?).lines() {
            let line = line?;
            let map: Map<String, Value> = serde_json::from_str(&line)?;
            let mut cells = Vec::with_capacity(schema.len());
            for (name, dtype) in schema.iter() {
                let v = map.get(name.as_str()).unwrap_or(&Value::Null);
                let cell = match dtype {
                    _ if v.is_null()
                        || (self.excel
                            && dtype == &DataType::String
                            && self.types[name.as_str()].text
                            && v.get("$excel_unless_string").and_then(Value::as_bool)
                                == Some(true)) =>
                    {
                        AnyValue::Null
                    }
                    DataType::Float64 => {
                        v.as_f64().map(AnyValue::Float64).unwrap_or(AnyValue::Null)
                    }
                    DataType::Int64 => v.as_i64().map(AnyValue::Int64).unwrap_or(AnyValue::Null),
                    DataType::Boolean => {
                        v.as_bool().map(AnyValue::Boolean).unwrap_or(AnyValue::Null)
                    }
                    _ => AnyValue::StringOwned(if self.excel {
                        v.get("$excel_display")
                            .and_then(Value::as_str)
                            .or_else(|| v.as_str())
                            .map(str::to_owned)
                            .unwrap_or_else(|| {
                                if v.is_f64() {
                                    v.as_f64()
                                        .map(|n| n.to_string())
                                        .unwrap_or_else(|| v.to_string())
                                } else {
                                    v.to_string()
                                }
                            })
                            .into()
                    } else {
                        v.as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| v.to_string())
                            .into()
                    }),
                };
                cells.push(cell);
            }
            bytes += line.len();
            rows.push(polars::frame::row::Row(cells));
            if rows.len() >= self.ctx.options.batch_rows
                || bytes >= self.ctx.limits.memory_bytes as usize / 8
            {
                writer.write_batch(&DataFrame::from_rows_and_schema(&rows, &schema)?)?;
                rows.clear();
                bytes = 0;
                self.ctx.check()?;
            }
        }
        if !rows.is_empty() {
            writer.write_batch(&DataFrame::from_rows_and_schema(&rows, &schema)?)?;
        }
        writer.finish()?;
        drop(writer);
        fs::remove_file(self.path)?;
        self.ctx.check()?;
        scan_file(&path, None)
    }
}

struct Records<'a>(&'a mut Normalizer);
impl<'de> DeserializeSeed<'de> for Records<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> std::result::Result<(), D::Error> {
        d.deserialize_seq(self)
    }
}
impl<'de> Visitor<'de> for Records<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "an array of records")
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<(), A::Error> {
        while let Some(value) = seq.next_element::<Value>()? {
            if let Value::Object(map) = value {
                self.0.row(map).map_err(serde::de::Error::custom)?;
            } else {
                return Err(serde::de::Error::custom("JSON records must be objects"));
            }
        }
        Ok(())
    }
}

struct Columns<'a> {
    ctx: &'a ExecutionContext,
    columns: &'a mut Vec<(String, PathBuf, u64)>,
}
struct ColumnValues<'a> {
    path: &'a Path,
    ctx: &'a ExecutionContext,
}
impl<'de> DeserializeSeed<'de> for ColumnValues<'_> {
    type Value = u64;
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> std::result::Result<u64, D::Error> {
        d.deserialize_seq(self)
    }
}
impl<'de> Visitor<'de> for ColumnValues<'_> {
    type Value = u64;
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "an array of column values")
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<u64, A::Error> {
        let mut out = BufWriter::new(File::create(self.path).map_err(serde::de::Error::custom)?);
        let mut n = 0;
        while let Some(v) = seq.next_element::<Value>()? {
            serde_json::to_writer(&mut out, &v).map_err(serde::de::Error::custom)?;
            out.write_all(b"\n").map_err(serde::de::Error::custom)?;
            n += 1;
            if n % self.ctx.options.batch_rows as u64 == 0 {
                out.flush().map_err(serde::de::Error::custom)?;
                self.ctx.check().map_err(serde::de::Error::custom)?;
            }
        }
        out.flush().map_err(serde::de::Error::custom)?;
        Ok(n)
    }
}
impl<'de> DeserializeSeed<'de> for Columns<'_> {
    type Value = ();
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> std::result::Result<(), D::Error> {
        d.deserialize_map(self)
    }
}
impl<'de> Visitor<'de> for Columns<'_> {
    type Value = ();
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "an object of column arrays")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> std::result::Result<(), A::Error> {
        while let Some(name) = map.next_key::<String>()? {
            let path = self.ctx.workspace.file("column");
            let n = map.next_value_seed(ColumnValues {
                path: &path,
                ctx: self.ctx,
            })?;
            if self.columns.iter().any(|(k, _, _)| k == &name) {
                return Err(serde::de::Error::custom("Duplicate JSON column"));
            }
            self.columns.push((name, path, n));
        }
        Ok(())
    }
}

fn normalize_json(path: &Path, ctx: &ExecutionContext) -> Result<LazyFrame> {
    let mut reader = BufReader::new(File::open(path)?);
    let first = loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            bail!("Empty JSON input");
        }
        if let Some(i) = buf.iter().position(|b| !b.is_ascii_whitespace()) {
            let c = buf[i];
            reader.consume(i);
            break c;
        }
        let n = buf.len();
        reader.consume(n);
    };
    let mut deserializer = serde_json::Deserializer::from_reader(reader);
    let mut normalizer = Normalizer::new(ctx, false, first == b'{')?;
    if first == b'[' {
        Records(&mut normalizer)
            .deserialize(&mut deserializer)
            .map_err(|error| ctx.check().err().unwrap_or_else(|| error.into()))?;
    } else if first == b'{' {
        let mut columns = vec![];
        Columns {
            ctx,
            columns: &mut columns,
        }
        .deserialize(&mut deserializer)
        .map_err(|error| ctx.check().err().unwrap_or_else(|| error.into()))?;
        let n = columns.first().map(|c| c.2).unwrap_or(0);
        if columns.iter().any(|c| c.2 != n) {
            bail!("Mismatched array lengths in JSON object columns");
        }
        let mut readers = columns
            .iter()
            .map(|(_, p, _)| Ok(BufReader::new(File::open(p)?)))
            .collect::<Result<Vec<_>>>()?;
        for _ in 0..n {
            let mut map = Map::new();
            for ((name, _, _), reader) in columns.iter().zip(&mut readers) {
                let mut line = String::new();
                reader.read_line(&mut line)?;
                map.insert(name.clone(), serde_json::from_str(&line)?);
            }
            normalizer.row(map)?;
        }
    } else {
        bail!("JSON must be an array of objects or an object of arrays");
    }
    deserializer.end()?;
    normalizer.finish()
}

fn normalize_excel(
    path: &Path,
    ctx: &ExecutionContext,
    selected_sheet: Option<&str>,
) -> Result<LazyFrame> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "xls" {
        if fs::metadata(path)?.len() > LARGE_FILE_BYTES {
            bail!(ExecutionError::Unsupported(
                "Large .xls workbooks require conversion to XLSX or Parquet".into()
            ));
        }
        return Ok(crate::core::loader::load_excel_sheet(path, selected_sheet)?.lazy());
    }
    // Calamine loads shared strings/styles on open; inspect their expanded ZIP sizes first.
    let mut archive = ::zip::ZipArchive::new(File::open(path)?)?;
    let mut metadata_bytes = 0u64;
    for i in 0..archive.len() {
        let entry = archive.by_index(i)?;
        if entry.name().contains("sharedStrings") || entry.name().contains("styles") {
            metadata_bytes = metadata_bytes.saturating_add(entry.size());
        }
    }
    if metadata_bytes.saturating_mul(8) > ctx.limits.memory_bytes / 2 {
        bail!(ExecutionError::ResourceLimit(
            "Excel shared strings/styles exceed the reader memory budget; convert to Parquet"
                .into()
        ));
    }
    drop(archive);
    let mut normalizer = Normalizer::new(ctx, true, false)?;
    let mut cells: Vec<(u32, Data)> = vec![];
    let mut row_index = None;
    let mut headers = Vec::<String>::new();
    fn flush(
        cells: &mut Vec<(u32, Data)>,
        headers: &mut Vec<String>,
        normalizer: &mut Normalizer,
    ) -> Result<()> {
        if headers.is_empty() {
            let width = cells.last().map(|c| c.0 + 1).unwrap_or(0);
            *headers = (0..width).map(|i| format!("col_{}", i + 1)).collect();
            for (i, v) in cells.iter() {
                headers[*i as usize] = match v {
                    Data::String(s) => s.trim().to_owned(),
                    Data::Int(n) => format!("col_{n}"),
                    Data::Float(n) => format!("col_{n}"),
                    Data::Bool(b) => format!("col_{b}"),
                    Data::DateTime(d) => format!("date_{d}"),
                    _ => format!("col_{}", i + 1),
                };
            }
            let mut distinct = std::collections::HashSet::new();
            if headers.iter().any(|h| !distinct.insert(h.clone())) {
                bail!("Duplicate Excel headers");
            }
            for name in headers.iter() {
                normalizer.names.push(name.clone());
                normalizer.types.insert(name.clone(), TypeInfo::new());
            }
        } else {
            let width = cells.last().map(|c| c.0 as usize + 1).unwrap_or(0);
            while headers.len() < width {
                let name = format!("col_{}", headers.len() + 1);
                if headers.contains(&name) {
                    bail!("Duplicate Excel headers");
                }
                headers.push(name.clone());
                normalizer.names.push(name.clone());
                normalizer.types.insert(name, TypeInfo::new());
            }
            let mut map = Map::new();
            for name in headers.iter() {
                map.insert(name.clone(), Value::Null);
            }
            for (i, v) in cells.iter() {
                if let Some(name) = headers.get(*i as usize) {
                    map.insert(
                        name.clone(),
                        match v {
                            Data::String(s) => Value::String(s.clone()),
                            Data::Int(n) => Value::from(*n),
                            Data::Float(n) => Value::from(*n),
                            Data::Bool(b) => Value::from(*b),
                            Data::Empty => Value::Null,
                            Data::DateTime(date)=>serde_json::json!({"$excel_display":date.to_string()}),
                            other => serde_json::json!({"$excel_display":other.to_string(),"$excel_unless_string":true}),
                        },
                    );
                }
            }
            normalizer.row(map)?;
        }
        cells.clear();
        Ok(())
    }
    macro_rules! read_book {
        ($typ:ty) => {{
            let mut book: $typ = open_workbook(path)?;
            let sheet = if let Some(name) = selected_sheet {
                name.to_owned()
            } else {
                book.sheet_names()
                    .first()
                    .cloned()
                    .context("Excel workbook has no sheets")?
            };
            let mut reader = book.worksheet_cells_reader(&sheet)?;
            let column_offset = reader.dimensions().start.1;
            while let Some(cell) = reader.next_cell()? {
                let (r, c) = cell.get_position();
                if row_index.is_some_and(|old| old != r) {
                    let old = row_index.context("Missing row index")?;
                    flush(&mut cells, &mut headers, &mut normalizer)?;
                    for _ in old + 1..r {
                        normalizer
                            .row(headers.iter().map(|h| (h.clone(), Value::Null)).collect())?;
                    }
                }
                row_index = Some(r);
                cells.push((
                    c.checked_sub(column_offset)
                        .context("Excel cell lies before declared column range")?,
                    Data::from(cell.get_value().clone()),
                ));
                if cells.len() * 64 > ctx.limits.memory_bytes as usize / 4 {
                    bail!(ExecutionError::ResourceLimit(
                        "Excel row exceeds memory budget".into()
                    ));
                }
            }
        }};
    }
    if ext == "xlsb" {
        read_book!(Xlsb<BufReader<File>>);
    } else {
        read_book!(Xlsx<BufReader<File>>);
    }
    if !cells.is_empty() {
        flush(&mut cells, &mut headers, &mut normalizer)?;
    }
    // Header-only sheets must still expose the inferred nullable columns.
    for name in headers {
        if !normalizer.types.contains_key(&name) {
            normalizer.names.push(name.clone());
            normalizer.types.insert(name, TypeInfo::new());
        }
    }
    normalizer.finish()
}
