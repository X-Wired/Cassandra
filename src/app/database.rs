use super::{
    projects::{self, CatalogEntry},
    *,
};
use crate::execution::{ExecutionContext, SourceFingerprint, storage::Publication, unique_id};
use futures_util::TryStreamExt;
use rusqlite::{Connection, OpenFlags, types::ValueRef};
use std::{
    collections::{BTreeMap, HashSet},
    time::Duration,
};
use tokio_postgres::{Client, Config, IsolationLevel, NoTls, config::SslMode, types::Type};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const QUERY_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "engine", rename_all = "snake_case")]
pub enum DatabaseConnection {
    Postgres {
        host: String,
        port: u16,
        initial_database: String,
        user: String,
        tls: bool,
        ca_path: Option<PathBuf>,
    },
    Sqlite {
        path: PathBuf,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub struct DatabaseTable {
    pub database: String,
    pub schema: String,
    pub table: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseOrigin {
    pub connection: DatabaseConnection,
    pub table: DatabaseTable,
    pub connected: bool,
}

#[derive(Serialize)]
pub struct DatabaseDiscovery {
    pub databases: Vec<String>,
    pub tables: Vec<DatabaseTable>,
    pub warnings: Vec<String>,
}

#[derive(Serialize)]
pub struct DatabaseImport {
    pub entries: Vec<CatalogEntry>,
    pub warnings: Vec<String>,
}

#[derive(Serialize)]
pub struct DatabaseRefresh {
    pub fingerprint: SourceFingerprint,
    pub warnings: Vec<String>,
}

fn postgres_error(error: tokio_postgres::Error) -> anyhow::Error {
    if let Some(code) = error.code() {
        anyhow!(
            "PostgreSQL rejected the operation (SQLSTATE {}).",
            code.code()
        )
    } else {
        anyhow!(
            "PostgreSQL connection or query failed. Check the address, TLS settings, and credentials."
        )
    }
}

async fn connect(
    connection: &DatabaseConnection,
    database: &str,
    password: Option<&str>,
) -> Result<Client> {
    let DatabaseConnection::Postgres {
        host,
        port,
        user,
        tls,
        ca_path,
        ..
    } = connection
    else {
        bail!("Expected a PostgreSQL connection");
    };
    if host.trim().is_empty()
        || host.contains(['/', '\\', '\0'])
        || *port == 0
        || user.is_empty()
        || database.is_empty()
    {
        bail!("Enter a valid PostgreSQL host, port, database and username");
    }
    let mut config = Config::new();
    config
        .port(*port)
        .user(user)
        .dbname(database)
        .connect_timeout(CONNECT_TIMEOUT);
    if let Some(password) = password {
        config.password(password);
    }
    if *tls {
        config.host(host).ssl_mode(SslMode::Require);
        let mut tls_config = native_tls::TlsConnector::builder();
        if let Some(path) = ca_path {
            if !path.is_absolute() || fs::metadata(path)?.len() > 1024 * 1024 {
                bail!("Select a valid CA certificate file");
            }
            tls_config.add_root_certificate(native_tls::Certificate::from_pem(&fs::read(path)?)?);
        }
        let connector = postgres_native_tls::MakeTlsConnector::new(tls_config.build()?);
        let (client, connection) = tokio::time::timeout(CONNECT_TIMEOUT, config.connect(connector))
            .await
            .context("PostgreSQL connection timed out")?
            .map_err(postgres_error)?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        Ok(client)
    } else {
        let ip = if host.eq_ignore_ascii_case("localhost") {
            std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
        } else {
            host.parse::<std::net::IpAddr>()
                .context("TLS can only be disabled for loopback hosts")?
        };
        if !ip.is_loopback() {
            bail!("TLS can only be disabled for loopback hosts");
        }
        config.hostaddr(ip).ssl_mode(SslMode::Disable);
        let (client, connection) = tokio::time::timeout(CONNECT_TIMEOUT, config.connect(NoTls))
            .await
            .context("PostgreSQL connection timed out")?
            .map_err(postgres_error)?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        Ok(client)
    }
}

async fn query<T>(
    future: impl std::future::Future<Output = std::result::Result<T, tokio_postgres::Error>>,
) -> Result<T> {
    tokio::time::timeout(QUERY_TIMEOUT, future)
        .await
        .context("PostgreSQL operation timed out")?
        .map_err(postgres_error)
}

fn sqlite_open(path: &Path, ctx: &ExecutionContext) -> Result<Connection> {
    if !path.is_absolute() || !fs::metadata(path)?.is_file() {
        bail!("Select a SQLite database file");
    }
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    connection.busy_timeout(CONNECT_TIMEOUT)?;
    connection.pragma_update(None, "trusted_schema", false)?;
    let cancel = ctx.cancel.clone();
    connection.progress_handler(10_000, Some(move || cancel.load(Ordering::Relaxed)))?;
    Ok(connection)
}

fn sqlite_tables(connection: &Connection) -> Result<Vec<DatabaseTable>> {
    let mut query = connection.prepare(
        "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name LIMIT 10001",
    )?;
    let tables = query
        .query_map([], |row| {
            Ok(DatabaseTable {
                database: "main".into(),
                schema: "main".into(),
                table: row.get(0)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if tables.len() > 10_000 {
        bail!("Database has more than 10,000 visible tables");
    }
    Ok(tables)
}

async fn postgres_tables(
    client: &impl tokio_postgres::GenericClient,
    database: &str,
) -> Result<Vec<DatabaseTable>> {
    let rows = query(client.query(
        "SELECT n.nspname, c.relname FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND n.nspname NOT LIKE 'pg\\_%'
           AND n.nspname <> 'information_schema'
           AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
           AND pg_catalog.has_table_privilege(c.oid, 'SELECT')
         ORDER BY n.nspname, c.relname LIMIT 10001",
        &[],
    ))
    .await?;
    if rows.len() > 10_000 {
        bail!("Database has more than 10,000 visible tables");
    }
    Ok(rows
        .iter()
        .map(|row| DatabaseTable {
            database: database.into(),
            schema: row.get(0),
            table: row.get(1),
        })
        .collect())
}

fn runtime() -> Result<tokio::runtime::Runtime> {
    Ok(tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?)
}

pub fn discover(
    connection: &DatabaseConnection,
    databases: &[String],
    password: Option<&str>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
) -> Result<DatabaseDiscovery> {
    let ctx = ExecutionContext::new(Default::default(), cancel)?;
    ctx.check()?;
    match connection {
        DatabaseConnection::Sqlite { path } => {
            let tables = sqlite_tables(&sqlite_open(path, &ctx)?);
            ctx.check()?;
            Ok(DatabaseDiscovery { databases: vec!["main".into()], tables: tables?, warnings: vec![] })
        }
        DatabaseConnection::Postgres { initial_database, .. } => runtime()?.block_on(async {
            if databases.is_empty() {
                let client = connect(connection, initial_database, password).await?;
                let rows = query(client.query(
                    "SELECT datname FROM pg_catalog.pg_database
                     WHERE datallowconn AND NOT datistemplate AND pg_catalog.has_database_privilege(oid, 'CONNECT')
                     ORDER BY datname LIMIT 10001", &[],
                )).await?;
                if rows.len() > 10_000 { bail!("Server has more than 10,000 visible databases"); }
                return Ok(DatabaseDiscovery { databases: rows.iter().map(|row| row.get(0)).collect(), tables: vec![], warnings: vec![] });
            }
            if databases.len() > 100 { bail!("Select at most 100 databases at a time"); }
            let mut result = DatabaseDiscovery { databases: databases.to_vec(), tables: vec![], warnings: vec![] };
            for database in databases {
                ctx.check()?;
                let attempt = async {
                    let client = connect(connection, database, password).await?;
                    postgres_tables(&client, database).await
                }.await;
                match attempt {
                    Ok(tables) => result.tables.extend(tables),
                    Err(error) => result.warnings.push(format!("{database}: {error}")),
                }
                if result.tables.len() > 10_000 { bail!("Selection has more than 10,000 visible tables"); }
            }
            ctx.check()?;
            Ok(result)
        }),
    }
}

fn quoted(identifier: &str) -> String {
    format!("\"{}\"", identifier.replace('"', "\"\""))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Int,
    Float,
    Bool,
    Binary,
    Text,
    Decimal(usize, usize),
}

impl Kind {
    fn dtype(self) -> DataType {
        match self {
            Self::Int => DataType::Int64,
            Self::Float => DataType::Float64,
            Self::Bool => DataType::Boolean,
            Self::Binary => DataType::Binary,
            Self::Text => DataType::String,
            Self::Decimal(precision, scale) => DataType::Decimal(precision, scale),
        }
    }
}

struct TableWriter {
    schema: Schema,
    values: Vec<Vec<AnyValue<'static>>>,
    rows: usize,
    written_rows: usize,
    bytes: u64,
    batch_limit: u64,
    writer: polars::io::parquet::write::BatchedWriter<fs::File>,
    path: PathBuf,
    disk_limit: u64,
}

impl TableWriter {
    fn new(
        path: &Path,
        fields: &[(String, Kind)],
        disk_limit: u64,
        ctx: &ExecutionContext,
    ) -> Result<Self> {
        if fields.is_empty() {
            bail!("Cannot import a table without columns");
        }
        let schema = fields
            .iter()
            .map(|(name, kind)| Field::new(name.into(), kind.dtype()))
            .collect::<Schema>();
        let writer = ParquetWriter::new(fs::File::create(path)?).batched(&schema)?;
        Ok(Self {
            schema,
            values: vec![Vec::new(); fields.len()],
            rows: 0,
            written_rows: 0,
            bytes: 0,
            batch_limit: (ctx.limits.memory_bytes / 8).min(16 * 1024 * 1024),
            writer,
            path: path.into(),
            disk_limit,
        })
    }

    fn row(&mut self, values: Vec<AnyValue<'static>>, ctx: &ExecutionContext) -> Result<()> {
        let bytes = values
            .iter()
            .map(|value| {
                (std::mem::size_of::<AnyValue>()
                    + match value {
                        AnyValue::BinaryOwned(value) => value.len(),
                        AnyValue::StringOwned(value) => value.len(),
                        _ => 0,
                    }) as u64
            })
            .sum::<u64>();
        if bytes > self.batch_limit {
            bail!("Database row exceeds the configured memory budget");
        }
        if self.rows >= 4096 || self.bytes + bytes > self.batch_limit {
            self.flush(ctx)?;
        }
        for (column, value) in self.values.iter_mut().zip(values) {
            column.push(value);
        }
        self.rows += 1;
        self.bytes += bytes;
        Ok(())
    }

    fn flush(&mut self, ctx: &ExecutionContext) -> Result<()> {
        ctx.check()?;
        if self.rows == 0 {
            return Ok(());
        }
        let columns = self
            .schema
            .iter()
            .zip(&mut self.values)
            .map(|((name, kind), values)| {
                let series = Series::from_any_values_and_dtype(name.clone(), values, kind, true)?;
                values.clear();
                Ok(series.into_column())
            })
            .collect::<PolarsResult<Vec<_>>>()?;
        self.writer
            .write_batch(&DataFrame::new(self.rows, columns)?)?;
        self.written_rows = self
            .written_rows
            .checked_add(self.rows)
            .context("Table row count overflow")?;
        if fs::metadata(&self.path)?.len() > self.disk_limit {
            bail!("Database import exceeds the configured disk budget");
        }
        self.rows = 0;
        self.bytes = 0;
        Ok(())
    }

    fn finish(mut self, ctx: &ExecutionContext) -> Result<u64> {
        self.flush(ctx)?;
        self.writer.finish()?;
        drop(self.writer);
        let file = fs::File::options().write(true).open(&self.path)?;
        file.sync_all()?;
        let size = file.metadata()?.len();
        if size > self.disk_limit {
            bail!("Database import exceeds the configured disk budget");
        }
        if ParquetReader::new(fs::File::open(&self.path)?).num_rows()? != self.written_rows {
            bail!("Imported Parquet row count does not match the database read");
        }
        ctx.check()?;
        Ok(size)
    }
}

fn sqlite_value(value: ValueRef<'_>, kind: Kind, mixed: bool) -> Result<AnyValue<'static>> {
    Ok(match (value, kind, mixed) {
        (ValueRef::Null, _, _) => AnyValue::Null,
        (ValueRef::Integer(value), Kind::Int, _) => AnyValue::Int64(value),
        (ValueRef::Real(value), Kind::Float, _) => AnyValue::Float64(value),
        (ValueRef::Integer(value), Kind::Float, _) => AnyValue::Float64(value as f64),
        (ValueRef::Blob(value), Kind::Binary, _) => AnyValue::BinaryOwned(value.to_vec()),
        (ValueRef::Text(value), Kind::Text, false) => {
            AnyValue::StringOwned(std::str::from_utf8(value)?.into())
        }
        (value, Kind::Text, true) => {
            use base64::{Engine, engine::general_purpose::STANDARD};
            AnyValue::StringOwned(
                match value {
                    ValueRef::Integer(value) => format!("integer:{value}"),
                    ValueRef::Real(value) => format!("real:{value}"),
                    ValueRef::Text(value) => format!("text:{}", std::str::from_utf8(value)?),
                    ValueRef::Blob(value) => format!("blob:{}", STANDARD.encode(value)),
                    ValueRef::Null => unreachable!("null handled before mixed types"),
                }
                .into(),
            )
        }
        _ => bail!("Unexpected SQLite value for the detected column type"),
    })
}

fn sqlite_export(
    connection: &Connection,
    table: &DatabaseTable,
    path: &Path,
    disk_limit: u64,
    ctx: &ExecutionContext,
    warnings: &mut Vec<String>,
) -> Result<u64> {
    let mut info = connection.prepare(
        "SELECT name, type FROM pragma_table_xinfo(?1, 'main') WHERE hidden <> 1 ORDER BY cid",
    )?;
    let columns = info
        .query_map([&table.table], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut statement = connection.prepare(&format!(
        "SELECT {} FROM main.{}",
        columns
            .iter()
            .map(|(name, _)| quoted(name))
            .collect::<Vec<_>>()
            .join(", "),
        quoted(&table.table)
    ))?;
    // SQLite allows the stored type to differ per cell. Detect the complete schema
    // within the same transaction before committing a Parquet row-group schema.
    let mut kinds = vec![0u8; columns.len()];
    {
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            ctx.check()?;
            for (i, seen) in kinds.iter_mut().enumerate() {
                *seen |= match row.get_ref(i)? {
                    ValueRef::Null => 0,
                    ValueRef::Integer(v) if v.unsigned_abs() <= (1u64 << 53) => 1,
                    ValueRef::Integer(_) => 2,
                    ValueRef::Real(_) => 4,
                    ValueRef::Text(_) => 8,
                    ValueRef::Blob(_) => 16,
                };
            }
        }
    }
    let mut mixed = vec![false; columns.len()];
    let fields = columns
        .into_iter()
        .zip(kinds)
        .enumerate()
        .map(|(i, ((name, declaration), seen))| {
            let kind = match seen {
                0 => {
                    let declaration = declaration.to_ascii_uppercase();
                    if declaration.contains("INT") {
                        Kind::Int
                    } else if declaration.contains("REAL")
                        || declaration.contains("FLOA")
                        || declaration.contains("DOUB")
                    {
                        Kind::Float
                    } else if declaration.contains("BLOB") {
                        Kind::Binary
                    } else {
                        Kind::Text
                    }
                }
                1..=3 => Kind::Int,
                4 | 5 => Kind::Float,
                8 => Kind::Text,
                16 => Kind::Binary,
                _ => {
                    mixed[i] = true;
                    warnings.push(format!(
                        "{}.{}: mixed SQLite values preserved as tagged text.",
                        table.table, name
                    ));
                    Kind::Text
                }
            };
            (name, kind)
        })
        .collect::<Vec<_>>();
    let mut writer = TableWriter::new(path, &fields, disk_limit, ctx)?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        ctx.check()?;
        let values = fields
            .iter()
            .enumerate()
            .map(|(i, (_, kind))| sqlite_value(row.get_ref(i)?, *kind, mixed[i]))
            .collect::<Result<Vec<_>>>()?;
        writer.row(values, ctx)?;
    }
    writer.finish(ctx)
}

async fn postgres_export(
    transaction: &tokio_postgres::Transaction<'_>,
    table: &DatabaseTable,
    path: &Path,
    disk_limit: u64,
    ctx: &ExecutionContext,
    warnings: &mut Vec<String>,
) -> Result<u64> {
    let qualified = format!("{}.{}", quoted(&table.schema), quoted(&table.table));
    let statement =
        query(transaction.prepare(&format!("SELECT * FROM {qualified} LIMIT 0"))).await?;
    let decimals = statement
        .columns()
        .iter()
        .filter_map(|column| {
            let (precision, scale) = decimal_dimensions(column)?;
            Some((column.name(), precision, scale))
        })
        .collect::<Vec<_>>();
    let mut exact_decimals = HashMap::new();
    if !decimals.is_empty() {
        let checks = decimals
            .iter()
            .map(|(name, _, _)| {
                let name = quoted(name);
                format!(
                    "pg_catalog.bool_or({name}::pg_catalog.text IN ('NaN','Infinity','-Infinity'))"
                )
            })
            .collect::<Vec<_>>()
            .join(", ");
        let row =
            query(transaction.query_one(&format!("SELECT {checks} FROM {qualified}"), &[])).await?;
        for (index, (name, precision, scale)) in decimals.into_iter().enumerate() {
            if !row
                .try_get::<_, Option<bool>>(index)
                .map_err(postgres_error)?
                .unwrap_or(false)
            {
                exact_decimals.insert(name, (precision, scale));
            }
        }
    }
    let mut expressions = Vec::new();
    let fields = statement
        .columns()
        .iter()
        .map(|column| {
            let name = quoted(column.name());
            let (kind, cast) = match *column.type_() {
                Type::INT2 | Type::INT4 | Type::INT8 => (Kind::Int, "int8"),
                Type::FLOAT4 | Type::FLOAT8 => (Kind::Float, "float8"),
                Type::BOOL => (Kind::Bool, "bool"),
                Type::BYTEA => (Kind::Binary, "bytea"),
                Type::VARCHAR | Type::TEXT | Type::NAME => (Kind::Text, "text"),
                Type::NUMERIC if exact_decimals.contains_key(column.name()) => {
                    let (precision, scale) = exact_decimals[column.name()];
                    (Kind::Decimal(precision, scale), "text")
                }
                _ => {
                    warnings.push(format!(
                        "{}.{}.{}: {} preserved as text.",
                        table.schema,
                        table.table,
                        column.name(),
                        column.type_().name()
                    ));
                    (Kind::Text, "text")
                }
            };
            expressions.push(format!("{name}::pg_catalog.{cast}"));
            (column.name().to_owned(), kind)
        })
        .collect::<Vec<_>>();
    let mut writer = TableWriter::new(path, &fields, disk_limit, ctx)?;
    let sql = format!("SELECT {} FROM {qualified}", expressions.join(", "));
    let rows = query(transaction.query_raw(
        &sql,
        std::iter::empty::<&(dyn tokio_postgres::types::ToSql + Sync)>(),
    ))
    .await?;
    tokio::pin!(rows);
    loop {
        ctx.check()?;
        let Some(row) = query(rows.as_mut().try_next()).await? else {
            break;
        };
        let values = fields
            .iter()
            .enumerate()
            .map(|(i, (_, kind))| postgres_value(&row, i, *kind))
            .collect::<Result<Vec<_>>>()?;
        writer.row(values, ctx)?;
    }
    writer.finish(ctx)
}

fn postgres_value(
    row: &tokio_postgres::Row,
    index: usize,
    kind: Kind,
) -> Result<AnyValue<'static>> {
    let value = match kind {
        Kind::Int => row
            .try_get::<_, Option<i64>>(index)
            .map(|v| v.map(AnyValue::Int64)),
        Kind::Float => row
            .try_get::<_, Option<f64>>(index)
            .map(|v| v.map(AnyValue::Float64)),
        Kind::Bool => row
            .try_get::<_, Option<bool>>(index)
            .map(|v| v.map(AnyValue::Boolean)),
        Kind::Binary => row
            .try_get::<_, Option<Vec<u8>>>(index)
            .map(|v| v.map(AnyValue::BinaryOwned)),
        Kind::Text => row
            .try_get::<_, Option<String>>(index)
            .map(|v| v.map(|s| AnyValue::StringOwned(s.into()))),
        Kind::Decimal(precision, scale) => {
            return Ok(row
                .try_get::<_, Option<&str>>(index)
                .map_err(postgres_error)?
                .map(|value| decimal_value(value, precision, scale))
                .transpose()?
                .unwrap_or(AnyValue::Null));
        }
    };
    Ok(value.map_err(postgres_error)?.unwrap_or(AnyValue::Null))
}

fn decimal_dimensions(column: &tokio_postgres::Column) -> Option<(usize, usize)> {
    if *column.type_() != Type::NUMERIC || column.type_modifier() < 4 {
        return None;
    }
    // PostgreSQL packs declared precision and signed scale into atttypmod.
    let modifier = (column.type_modifier() - 4) as usize;
    let precision = modifier >> 16;
    let scale = modifier & 0x7ff;
    (precision <= 38 && precision > 0 && scale <= precision).then_some((precision, scale))
}

fn decimal_value(value: &str, precision: usize, scale: usize) -> Result<AnyValue<'static>> {
    let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
    if fraction.len() > scale {
        bail!("PostgreSQL decimal exceeds its declared scale");
    }
    let mut digits = whole.to_owned();
    digits.push_str(fraction);
    digits.extend(std::iter::repeat_n('0', scale - fraction.len()));
    let coefficient = digits
        .parse::<i128>()
        .context("PostgreSQL decimal exceeds the supported precision")?;
    Ok(AnyValue::Decimal(coefficient, precision, scale))
}

fn export_tables(
    connection: &DatabaseConnection,
    password: Option<&str>,
    outputs: &[(DatabaseTable, PathBuf)],
    ctx: &ExecutionContext,
) -> Result<Vec<String>> {
    let mut budget = ctx.limits.temp_bytes;
    let mut warnings = Vec::new();
    match connection {
        DatabaseConnection::Sqlite { path } => {
            let mut connection = sqlite_open(path, ctx)?;
            let tx = connection.transaction()?;
            let available = sqlite_tables(&tx)?.into_iter().collect::<HashSet<_>>();
            for (table, output) in outputs {
                ctx.check()?;
                if !available.contains(table) { bail!("SQLite table is no longer available: {}", table.table); }
                budget -= sqlite_export(&tx, table, output, budget, ctx, &mut warnings)?;
            }
            tx.commit()?;
        }
        DatabaseConnection::Postgres { .. } => runtime()?.block_on(async {
            let mut groups = BTreeMap::<&str, Vec<_>>::new();
            for pair in outputs { groups.entry(&pair.0.database).or_default().push(pair); }
            for (database, group) in groups {
                ctx.check()?;
                let mut client = connect(connection, database, password).await?;
                let tx = query(client.build_transaction().read_only(true).isolation_level(IsolationLevel::RepeatableRead).start()).await?;
                query(tx.batch_execute("SET LOCAL search_path = pg_catalog; SET LOCAL statement_timeout = '60s'; SET LOCAL timezone = 'UTC'")).await?;
                let available = postgres_tables(&tx, database).await?.into_iter().collect::<HashSet<_>>();
                for (table, output) in group {
                    ctx.check()?;
                    if !available.contains(table) { bail!("PostgreSQL table is no longer available: {}.{}", table.schema, table.table); }
                    budget -= postgres_export(&tx, table, output, budget, ctx, &mut warnings).await?;
                }
                query(tx.commit()).await?;
            }
            Ok::<_, anyhow::Error>(())
        })?,
    }
    ctx.check()?;
    Ok(warnings)
}

fn alias_for(table: &DatabaseTable, aliases: &mut HashSet<String>) -> String {
    let base: String = table
        .table
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let base = if base.is_empty() || base.starts_with(|c: char| c.is_ascii_digit()) {
        format!("t_{base}")
    } else {
        base
    };
    let mut alias = base.clone();
    let mut suffix = 2;
    while !aliases.insert(alias.to_ascii_lowercase()) {
        alias = format!("{base}_{suffix}");
        suffix += 1;
    }
    alias
}

impl DatabaseConnection {
    pub fn normalized(mut self) -> Result<Self> {
        match &mut self {
            Self::Sqlite { path } => {
                if !path.is_absolute() {
                    bail!("SQLite path must be absolute");
                }
                *path = fs::canonicalize(&*path)?;
            }
            Self::Postgres { host, .. } => {
                *host = host
                    .trim()
                    .trim_start_matches('[')
                    .trim_end_matches(']')
                    .to_ascii_lowercase();
            }
        }
        Ok(self)
    }

    pub fn same_endpoint(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Sqlite { path }, Self::Sqlite { path: right }) => path == right,
            (
                Self::Postgres { host, port, .. },
                Self::Postgres {
                    host: right,
                    port: right_port,
                    ..
                },
            ) => host == right && port == right_port,
            _ => false,
        }
    }
}

impl CassandraApp {
    pub fn add_quick_database_sources(
        &self,
        root: &Path,
        connection: DatabaseConnection,
        tables: Vec<DatabaseTable>,
    ) -> Result<DatabaseImport> {
        if tables.is_empty() || tables.len() > 10_000 {
            bail!("Select between 1 and 10,000 tables");
        }
        let connection = connection.normalized()?;
        let ctx = ExecutionContext::new(Default::default(), Default::default())?;
        let directory = projects::owned_path(root, Path::new(projects::DATABASE_SOURCES))?;
        let mut seen = HashSet::new();
        let mut entries = Vec::new();
        for table in tables {
            if table.database.trim().is_empty()
                || table.schema.trim().is_empty()
                || table.table.trim().is_empty()
                || table.database.contains('\0')
                || table.schema.contains('\0')
                || table.table.contains('\0')
            {
                bail!("Selected database table has an invalid name");
            }
            if !seen.insert(table.clone()) {
                continue;
            }
            let id = unique_id();
            let filename = format!("{id}.parquet");
            entries.push(CatalogEntry {
                id: id.clone(),
                alias: String::new(),
                path: directory.join(&id).join(filename),
                read_options: Default::default(),
                fingerprint: None,
                database: Some(DatabaseOrigin {
                    connection: connection.clone(),
                    table,
                    connected: true,
                }),
            });
        }
        let entries = self.register_database_entries(root, entries, &ctx, alias_for)?;
        Ok(DatabaseImport {
            entries,
            warnings: vec![],
        })
    }

    pub fn import_database(
        &self,
        root: &Path,
        connection: DatabaseConnection,
        tables: Vec<DatabaseTable>,
        connected: bool,
        password: Option<&str>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<DatabaseImport> {
        if tables.is_empty() || tables.len() > 10_000 {
            bail!("Select between 1 and 10,000 tables");
        }
        let connection = connection.normalized()?;
        let ctx = ExecutionContext::new(Default::default(), cancel)?;
        let current = self.open_project(root)?.project;
        let mut seen = HashSet::new();
        let mut entries = Vec::new();
        let mut outputs = Vec::new();
        let target = projects::owned_path(
            root,
            &Path::new(projects::DATABASE_SOURCES).join(unique_id()),
        )?;
        let publication = Publication::directory(&target)?;
        fs::create_dir(&publication.staging)?;
        for table in tables {
            if !seen.insert(table.clone())
                || current.catalog.iter().any(|entry| {
                    entry.database.as_ref().is_some_and(|origin| {
                        origin.connection.same_endpoint(&connection) && origin.table == table
                    })
                })
            {
                continue;
            }
            let id = unique_id();
            let filename = format!("{id}.parquet");
            outputs.push((table.clone(), publication.staging.join(&filename)));
            entries.push(CatalogEntry {
                id,
                alias: String::new(),
                path: target.join(filename),
                read_options: Default::default(),
                fingerprint: None,
                database: Some(DatabaseOrigin {
                    connection: connection.clone(),
                    table,
                    connected,
                }),
            });
        }
        if entries.is_empty() {
            return Ok(DatabaseImport {
                entries,
                warnings: vec![],
            });
        }
        let exported = export_tables(&connection, password, &outputs, &ctx);
        ctx.check()?;
        let warnings = exported?;
        for (entry, (_, staging)) in entries.iter_mut().zip(&outputs) {
            if !connected {
                let mut fingerprint = SourceFingerprint::read(staging)?;
                fingerprint.path = entry.path.clone();
                entry.fingerprint = Some(fingerprint);
            }
        }
        self.publish_database_entries(root, publication, &target, &mut entries, &ctx, alias_for)?;
        Ok(DatabaseImport { entries, warnings })
    }

    pub fn refresh_database(
        &self,
        root: &Path,
        id: &str,
        password: Option<&str>,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<DatabaseRefresh> {
        let project = self.open_project(root)?.project;
        let entry = project
            .catalog
            .iter()
            .find(|entry| entry.id == id)
            .context("Database source is no longer registered")?;
        let origin = entry
            .database
            .as_ref()
            .filter(|origin| origin.connected)
            .context("Source does not support refresh")?;
        let path = projects::database_source_path(root, &entry.path, id)?;
        let previous = if path.try_exists()? {
            Some(SourceFingerprint::read(&path)?)
        } else {
            None
        };
        let ctx = ExecutionContext::new(Default::default(), cancel)?;
        let publication = Publication::new(&path)?;
        let exported = export_tables(
            &origin.connection,
            password,
            &[(origin.table.clone(), publication.staging.clone())],
            &ctx,
        );
        ctx.check()?;
        let warnings = exported?;
        let mut fingerprint = SourceFingerprint::read(&publication.staging)?;
        fingerprint.path = entry.path.clone();
        self.replace_database_source(root, id, &path, &publication.staging, previous, &ctx)?;
        Ok(DatabaseRefresh {
            fingerprint,
            warnings,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::execution::storage::Workspace;

    fn table(name: &str) -> DatabaseTable {
        DatabaseTable {
            database: "main".into(),
            schema: "main".into(),
            table: name.into(),
        }
    }

    #[test]
    fn exact_decimal_survives_parquet() -> Result<()> {
        let workspace = Workspace::new(None)?;
        let path = workspace.file("parquet");
        let ctx = ExecutionContext::new(Default::default(), Default::default())?;
        let mut writer = TableWriter::new(
            &path,
            &[("amount".into(), Kind::Decimal(38, 2))],
            ctx.limits.temp_bytes,
            &ctx,
        )?;
        writer.row(
            vec![decimal_value("-12345678901234567890.10", 38, 2)?],
            &ctx,
        )?;
        writer.row(vec![AnyValue::Null], &ctx)?;
        writer.finish(&ctx)?;
        let frame = load_data(&path, None)?;
        let column = frame.column("amount")?;
        assert_eq!(column.dtype(), &DataType::Decimal(38, 2));
        assert_eq!(
            column.get(0)?,
            AnyValue::Decimal(-1234567890123456789010, 38, 2)
        );
        assert_eq!(column.null_count(), 1);
        Ok(())
    }

    #[test]
    fn sqlite_import_refresh_and_failed_refresh_preserves_copy() -> Result<()> {
        let workspace = Workspace::new(None)?;
        let root = &workspace.path;
        let path = root.join("local.sqlite");
        let sqlite = Connection::open(&path)?;
        sqlite.execute_batch(
            "CREATE TABLE orders (id INTEGER, value);
             INSERT INTO orders VALUES (9223372036854775807, X'00ff'), (2, 'mixed'), (3, NULL);
             CREATE TABLE empty (id INTEGER);",
        )?;
        let app = CassandraApp::default();
        app.create_project(root, "Database project".into())?;
        let connection = DatabaseConnection::Sqlite { path };
        let discovery = discover(&connection, &[], None, Default::default())?;
        assert_eq!(discovery.tables, [table("empty"), table("orders")]);
        let result = app.import_database(
            root,
            connection.clone(),
            discovery.tables,
            true,
            None,
            Default::default(),
        )?;
        assert_eq!(result.entries.len(), 2);
        assert_eq!(result.warnings.len(), 1);
        let entry = result
            .entries
            .iter()
            .find(|entry| entry.alias == "orders")
            .unwrap();
        let empty = result
            .entries
            .iter()
            .find(|entry| entry.alias == "empty")
            .unwrap();
        assert_eq!(load_data(&empty.path, None)?.shape(), (0, 1));
        let frame = load_data(&entry.path, None)?;
        assert_eq!(frame.shape(), (3, 2));
        assert_eq!(frame.column("id")?.i64()?.get(0), Some(i64::MAX));
        assert_eq!(frame.column("value")?.str()?.get(0), Some("blob:AP8="));
        assert_eq!(frame.column("value")?.null_count(), 1);
        assert!(
            app.open_project(root)?
                .sources
                .iter()
                .all(|source| source.status == "available")
        );
        sqlite.execute("INSERT INTO orders VALUES (4, 'new')", [])?;
        app.refresh_database(root, &entry.id, None, Default::default())?;
        assert_eq!(load_data(&entry.path, None)?.height(), 4);
        sqlite.execute("DROP TABLE orders", [])?;
        assert!(
            app.refresh_database(root, &entry.id, None, Default::default())
                .is_err()
        );
        assert_eq!(load_data(&entry.path, None)?.height(), 4);
        sqlite.execute("CREATE TABLE another (id INTEGER)", [])?;
        assert!(
            app.import_database(
                root,
                connection,
                vec![table("another"), table("missing")],
                false,
                None,
                Default::default()
            )
            .is_err()
        );
        assert_eq!(app.open_project(root)?.project.catalog.len(), 2);
        Ok(())
    }

    #[test]
    #[ignore = "requires a disposable loopback PostgreSQL server; set CASSANDRA_TEST_PG_PORT"]
    fn postgres_import_permissions_and_connection_failures() -> Result<()> {
        let port = std::env::var("CASSANDRA_TEST_PG_PORT")?.parse()?;
        let admin = DatabaseConnection::Postgres {
            host: "127.0.0.1".into(),
            port,
            initial_database: "postgres".into(),
            user: "postgres".into(),
            tls: false,
            ca_path: None,
        };
        let admin_password = Some("cassandra-fixture-admin");
        let password = Some("cassandra-fixture-reader");
        let name = |suffix: &str| format!("cassandra_fixture_{}_{}", std::process::id(), suffix);
        let reader = name("reader");
        let db_a = name("a");
        let db_b = name("b");
        let hidden = name("hidden");
        runtime()?.block_on(async {
            let client = connect(&admin, "postgres", admin_password).await?;
            let role = quoted(&reader);
            query(client.batch_execute(&format!("CREATE ROLE {role} LOGIN PASSWORD 'cassandra-fixture-reader'"))).await?;
            for database in [&db_a, &db_b, &hidden] {
                query(client.batch_execute(&format!("CREATE DATABASE {}", quoted(database)))).await?;
            }
            query(client.batch_execute(&format!("REVOKE CONNECT ON DATABASE {} FROM PUBLIC", quoted(&hidden)))).await?;
            for database in [&db_a, &db_b] {
                let fixture = connect(&admin, database, admin_password).await?;
                query(fixture.batch_execute(&format!(
                    "CREATE SCHEMA sales; GRANT USAGE ON SCHEMA sales TO {role};
                     CREATE TABLE sales.\"Orders.2026\" (id BIGINT, amount NUMERIC(30, 2), valid BOOL, body BYTEA);
                     INSERT INTO sales.\"Orders.2026\" VALUES (9223372036854775807, 12345678901234567890.10, TRUE, NULL);
                     CREATE TABLE sales.secret (id BIGINT);
                     GRANT SELECT ON sales.\"Orders.2026\" TO {role};"
                ))).await?;
            }
            Ok::<_, anyhow::Error>(())
        })?;
        let connection = DatabaseConnection::Postgres {
            host: "127.0.0.1".into(),
            port,
            initial_database: "postgres".into(),
            user: reader.clone(),
            tls: false,
            ca_path: None,
        };
        let available = discover(&connection, &[], password, Default::default())?;
        assert!(available.databases.contains(&db_a) && available.databases.contains(&db_b));
        assert!(!available.databases.contains(&hidden));
        assert!(discover(&connection, &[], Some("wrong-password"), Default::default()).is_err());
        let tables = discover(&connection, &[db_a, db_b], password, Default::default())?.tables;
        assert_eq!(tables.len(), 2);
        assert!(tables.iter().all(|table| table.table == "Orders.2026"));
        if let Some(ca) = std::env::var_os("CASSANDRA_TEST_PG_CA") {
            let tls = DatabaseConnection::Postgres {
                host: "localhost".into(),
                port,
                initial_database: "postgres".into(),
                user: reader.clone(),
                tls: true,
                ca_path: Some(ca.into()),
            };
            assert!(discover(&tls, &[], password, Default::default()).is_ok());
            let invalid_tls = DatabaseConnection::Postgres {
                host: "127.0.0.1".into(),
                port,
                initial_database: "postgres".into(),
                user: reader.clone(),
                tls: true,
                ca_path: None,
            };
            assert!(discover(&invalid_tls, &[], password, Default::default()).is_err());
        }
        let workspace = Workspace::new(None)?;
        let app = CassandraApp::default();
        app.create_project(&workspace.path, "Postgres fixture".into())?;
        let imported = app.import_database(
            &workspace.path,
            connection,
            tables,
            true,
            password,
            Default::default(),
        )?;
        assert_eq!(imported.entries.len(), 2);
        let first = &imported.entries[0];
        let frame = load_data(&first.path, None)?;
        assert_eq!(frame.column("id")?.i64()?.get(0), Some(i64::MAX));
        assert_eq!(
            frame.column("amount")?.get(0)?,
            AnyValue::Decimal(1234567890123456789010, 30, 2)
        );
        assert!(
            !fs::read_to_string(workspace.path.join("project.json"))?
                .contains("cassandra-fixture-reader")
        );
        runtime()?.block_on(async {
            let client = connect(&admin, "postgres", admin_password).await?;
            query(client.batch_execute(&format!("ALTER ROLE {} NOLOGIN", quoted(&reader)))).await
        })?;
        assert!(
            app.refresh_database(&workspace.path, &first.id, password, Default::default())
                .is_err()
        );
        assert_eq!(load_data(&first.path, None)?.height(), 1);
        Ok(())
    }
}
