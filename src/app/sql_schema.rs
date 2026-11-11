use super::*;
use crate::execution::{ExecutionContext, SourceFingerprint};
use sqlparser::{
    ast::{
        AlterTableOperation, ColumnOption, Expr, ForeignKeyConstraint, Ident, ObjectName,
        Statement, TableConstraint,
    },
    dialect::{PostgreSqlDialect, SQLiteDialect},
    parser::Parser,
};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader},
};

#[derive(Serialize)]
pub struct SchemaGraph {
    pub tables: Vec<SchemaTable>,
    pub foreign_keys: Vec<SchemaForeignKey>,
    pub warnings: Vec<String>,
}

#[derive(Serialize)]
pub struct SchemaTable {
    pub id: String,
    pub name: String,
    pub columns: Vec<SchemaColumn>,
    pub primary_key: Vec<String>,
}

#[derive(Serialize)]
pub struct SchemaColumn {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
}

#[derive(Serialize)]
pub struct SchemaForeignKey {
    pub source: String,
    pub columns: Vec<String>,
    pub target: String,
    pub referenced_columns: Vec<String>,
    pub resolved: bool,
}

fn ident(name: &Ident) -> String {
    if name.quote_style.is_some() {
        name.value.clone()
    } else {
        name.value.to_ascii_lowercase()
    }
}

fn name_parts(name: &ObjectName) -> Vec<String> {
    name.0
        .iter()
        .map(|part| part.as_ident().map_or_else(|| part.to_string(), ident))
        .collect()
}

fn table_id(parts: &[String]) -> String {
    // Length prefixes distinguish quoted dots from qualification.
    parts
        .iter()
        .map(|part| format!("{}:{part}", part.len()))
        .collect()
}

type Tables = BTreeMap<Vec<String>, SchemaTable>;
type PendingKeys = Vec<(Vec<String>, Vec<String>, ForeignKeyConstraint)>;

fn resolve(tables: &Tables, name: &[String], source: &[String]) -> Option<Vec<String>> {
    if name.len() > 1 {
        return tables.contains_key(name).then(|| name.to_vec());
    }
    let preferred = if source.len() > 1 {
        [source[..source.len() - 1].to_vec(), name.to_vec()].concat()
    } else {
        vec!["public".to_owned(), name[0].clone()]
    };
    if tables.contains_key(&preferred) {
        return Some(preferred);
    }
    if tables.contains_key(name) {
        return Some(name.to_vec());
    }
    let mut candidates = tables.keys().filter(|key| key.last() == name.last());
    let first = candidates.next()?;
    candidates.next().is_none().then(|| first.clone())
}

fn add_constraint(
    table: &mut SchemaTable,
    name: &[String],
    constraint: TableConstraint,
    keys: &mut PendingKeys,
) {
    match constraint {
        TableConstraint::PrimaryKey(key) => {
            table.primary_key = key
                .columns
                .iter()
                .filter_map(|column| {
                    if let Expr::Identifier(value) = &column.column.expr {
                        Some(ident(value))
                    } else {
                        None
                    }
                })
                .collect();
        }
        TableConstraint::ForeignKey(key) => {
            keys.push((name.to_vec(), key.columns.iter().map(ident).collect(), key));
        }
        _ => {}
    }
}

// SQL statement boundaries outside quoted strings, comments and PostgreSQL dollar bodies.
#[derive(Default)]
enum Lex {
    #[default]
    Plain,
    Quote(u8, bool),
    Block(usize),
    Dollar(Vec<u8>),
}

fn first_words(sql: &str) -> Vec<String> {
    sql.split_ascii_whitespace()
        .take(3)
        .map(str::to_ascii_uppercase)
        .collect()
}

impl CassandraApp {
    pub fn inspect_sql_schema(
        &self,
        root: &Path,
        document_id: &str,
        cancel: Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<SchemaGraph> {
        let document = self
            .open_project(root)?
            .project
            .sql_documents
            .into_iter()
            .find(|document| document.id == document_id)
            .context("SQL document is no longer registered")?;
        let fingerprint = SourceFingerprint::read(&document.path)?;
        let ctx = ExecutionContext::new(Default::default(), cancel)?;
        let result = parse_schema(BufReader::new(fs::File::open(&document.path)?), &ctx)?;
        fingerprint.verify()?;
        Ok(result)
    }
}

fn parse_schema(mut reader: impl BufRead, ctx: &ExecutionContext) -> Result<SchemaGraph> {
    const STATEMENT_LIMIT: usize = 2 * 1024 * 1024;
    let mut tables = Tables::new();
    let mut keys = PendingKeys::new();
    let mut warnings = Vec::new();
    let mut line = Vec::new();
    let mut sql = Vec::new();
    let mut lex = Lex::Plain;
    let mut copy_data = false;
    let mut truncated = false;
    let mut line_number = 0;
    let mut statement_line = 1;
    let mut sqlite = false;
    let mut schema_bytes = 0u64;
    let schema_budget = (ctx.limits.memory_bytes / 16).min(8 * 1024 * 1024);
    let mut apply = |bytes: &[u8], line: usize, truncated: bool, sqlite: bool| -> Result<bool> {
        let prefix = match std::str::from_utf8(bytes) {
            Ok(sql) => sql,
            Err(error) if truncated && error.error_len().is_none() => {
                std::str::from_utf8(&bytes[..error.valid_up_to()])?
            }
            Err(error) => return Err(error).context("SQL documents must use UTF-8"),
        };
        let sql = prefix.trim();
        let words = first_words(sql);
        let starts = |prefix: &[&str]| {
            words
                .iter()
                .map(String::as_str)
                .take(prefix.len())
                .eq(prefix.iter().copied())
        };
        if starts(&["COPY"]) {
            return Ok(sql
                .trim_end_matches(';')
                .split_ascii_whitespace()
                .collect::<Vec<_>>()
                .windows(2)
                .any(|pair| {
                    pair[0].eq_ignore_ascii_case("FROM") && pair[1].eq_ignore_ascii_case("STDIN")
                }));
        }
        if !(starts(&["CREATE", "TABLE"])
            || starts(&["CREATE", "TEMP", "TABLE"])
            || starts(&["CREATE", "TEMPORARY", "TABLE"])
            || starts(&["ALTER", "TABLE"]))
        {
            if warnings.len() < 100
                && (starts(&["DROP", "TABLE"]) || starts(&["CREATE", "VIRTUAL", "TABLE"]))
            {
                warnings.push(format!("Unsupported table statement at line {line}."));
            }
            return Ok(false);
        }
        let parsed = if truncated {
            None
        } else if sqlite {
            Parser::parse_sql(&SQLiteDialect {}, sql)
                .or_else(|_| Parser::parse_sql(&PostgreSqlDialect {}, sql))
                .ok()
        } else {
            Parser::parse_sql(&PostgreSqlDialect {}, sql)
                .or_else(|_| Parser::parse_sql(&SQLiteDialect {}, sql))
                .ok()
        };
        let Some(statements) = parsed else {
            if warnings.len() < 100 {
                warnings.push(format!("Could not parse schema statement at line {line}."));
            }
            return Ok(false);
        };
        schema_bytes += bytes.len() as u64;
        if schema_bytes > schema_budget {
            bail!("SQL diagram exceeds the configured schema budget");
        }
        for statement in statements {
            match statement {
                Statement::CreateTable(create) => {
                    let name = name_parts(&create.name);
                    if tables.contains_key(&name) && create.if_not_exists {
                        continue;
                    }
                    if tables.len() >= 10_000 {
                        bail!("SQL diagram exceeds 10,000 tables");
                    }
                    let mut table = SchemaTable {
                        id: table_id(&name),
                        name: create.name.to_string(),
                        columns: vec![],
                        primary_key: vec![],
                    };
                    for column in create.columns {
                        let column_name = ident(&column.name);
                        let mut nullable = true;
                        for option in column.options {
                            match option.option {
                                ColumnOption::NotNull => nullable = false,
                                ColumnOption::PrimaryKey(_) => {
                                    table.primary_key.push(column_name.clone())
                                }
                                ColumnOption::ForeignKey(key) => {
                                    keys.push((name.clone(), vec![column_name.clone()], key))
                                }
                                _ => {}
                            }
                        }
                        table.columns.push(SchemaColumn {
                            name: column_name,
                            data_type: column.data_type.to_string(),
                            nullable,
                        });
                    }
                    for constraint in create.constraints {
                        add_constraint(&mut table, &name, constraint, &mut keys);
                    }
                    if warnings.len() < 100 && table.columns.is_empty() {
                        warnings.push(format!(
                            "Column definitions unavailable for {}.",
                            table.name
                        ));
                    }
                    tables.insert(name, table);
                }
                Statement::AlterTable(alter) => {
                    let name = name_parts(&alter.name);
                    let resolved = resolve(&tables, &name, &name);
                    for operation in alter.operations {
                        if let (Some(name), AlterTableOperation::AddConstraint { constraint, .. }) =
                            (&resolved, operation)
                        {
                            if let Some(table) = tables.get_mut(name) {
                                add_constraint(table, name, constraint, &mut keys);
                            }
                        } else if warnings.len() < 100 {
                            warnings
                                .push(format!("Unsupported ALTER TABLE operation at line {line}."));
                        }
                    }
                }
                _ => {}
            }
        }
        Ok(false)
    };
    loop {
        ctx.check()?;
        line.clear();
        let max_line = (ctx.limits.memory_bytes / 8).min(32 * 1024 * 1024);
        if std::io::Read::take(&mut reader, max_line + 1).read_until(b'\n', &mut line)? == 0 {
            break;
        }
        if line.len() as u64 > max_line {
            bail!("SQL dump line exceeds the configured read budget");
        }
        line_number += 1;
        if line_number == 1 && line.starts_with(&[0xef, 0xbb, 0xbf]) {
            line.drain(..3);
        }
        std::str::from_utf8(&line).context("SQL documents must use UTF-8")?;
        let trimmed = line.trim_ascii();
        if copy_data {
            copy_data = trimmed != b"\\.";
            continue;
        }
        if matches!(lex, Lex::Plain) && sql.iter().all(u8::is_ascii_whitespace) {
            if trimmed.starts_with(b"\\") {
                continue;
            }
            sqlite |= trimmed.eq_ignore_ascii_case(b"PRAGMA foreign_keys=OFF;")
                || trimmed.eq_ignore_ascii_case(b"BEGIN TRANSACTION;");
        }
        let mut i = 0;
        while i < line.len() {
            let tail = &line[i..];
            let byte = tail[0];
            let mut consumed = 1;
            let mut omit = false;
            let mut finished = false;
            match &mut lex {
                Lex::Plain => match byte {
                    b'-' if tail.starts_with(b"--") => break,
                    b'/' if tail.starts_with(b"/*") => {
                        lex = Lex::Block(1);
                        consumed = 2;
                        omit = true;
                    }
                    b'\'' | b'"' | b'`' => {
                        let escaped = !sqlite
                            && byte == b'\''
                            && i > 0
                            && matches!(line[i - 1], b'e' | b'E')
                            && (i == 1
                                || !line[i - 2].is_ascii_alphanumeric() && line[i - 2] != b'_');
                        lex = Lex::Quote(byte, escaped);
                    }
                    b'[' if sqlite => lex = Lex::Quote(b']', false),
                    b'$' if !sqlite
                        && (i == 0
                            || !line[i - 1].is_ascii_alphanumeric() && line[i - 1] != b'_') =>
                    {
                        if let Some(end) = tail[1..]
                            .iter()
                            .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'$'))
                            .position(|&b| b == b'$')
                        {
                            consumed = end + 2;
                            lex = Lex::Dollar(tail[..consumed].to_vec());
                        }
                    }
                    b';' => finished = true,
                    _ => {}
                },
                Lex::Quote(quote, escaped) => {
                    if (*escaped && byte == b'\\' || byte == *quote && tail.get(1) == Some(quote))
                        && tail.len() > 1
                    {
                        consumed = 2;
                    } else if byte == *quote {
                        lex = Lex::Plain;
                    }
                }
                Lex::Block(depth) => {
                    omit = true;
                    if tail.starts_with(b"/*") {
                        *depth += 1;
                        consumed = 2;
                    }
                    if tail.starts_with(b"*/") {
                        *depth -= 1;
                        consumed = 2;
                        if *depth == 0 {
                            lex = Lex::Plain;
                        }
                    }
                }
                Lex::Dollar(delimiter) if tail.starts_with(delimiter) => {
                    consumed = delimiter.len();
                    lex = Lex::Plain;
                }
                Lex::Dollar(_) => {}
            }
            if !omit {
                if sql.is_empty() && !byte.is_ascii_whitespace() {
                    statement_line = line_number;
                }
                if !sql.is_empty() || !byte.is_ascii_whitespace() {
                    if sql.len() + consumed <= STATEMENT_LIMIT {
                        sql.extend_from_slice(&tail[..consumed]);
                    } else {
                        truncated = true;
                    }
                }
            } else if !sql.is_empty()
                && !sql.last().is_some_and(u8::is_ascii_whitespace)
                && sql.len() < STATEMENT_LIMIT
            {
                sql.push(b' ');
            }
            i += consumed;
            if finished {
                copy_data = apply(&sql, statement_line, truncated, sqlite)?;
                sql.clear();
                truncated = false;
                if copy_data {
                    break;
                }
            }
        }
        if !sql.is_empty()
            && matches!(lex, Lex::Plain)
            && !sql.last().is_some_and(u8::is_ascii_whitespace)
            && sql.len() < STATEMENT_LIMIT
        {
            sql.push(b' ');
        }
    }
    if copy_data || !matches!(lex, Lex::Plain) {
        bail!("Incomplete SQL statement or COPY block at end of file");
    }
    if !sql.is_empty() {
        apply(&sql, statement_line, truncated, sqlite)?;
    }
    let mut foreign_keys = Vec::with_capacity(keys.len());
    for (source, columns, key) in keys {
        let name = name_parts(&key.foreign_table);
        let target = resolve(&tables, &name, &source);
        let target_table = target.as_ref().and_then(|target| tables.get(target));
        let referenced_columns = if key.referred_columns.is_empty() {
            target_table
                .map(|t| t.primary_key.clone())
                .unwrap_or_default()
        } else {
            key.referred_columns.iter().map(ident).collect()
        };
        let resolved = target_table.is_some_and(|table| {
            columns.len() == referenced_columns.len()
                && referenced_columns
                    .iter()
                    .all(|name| table.columns.iter().any(|c| &c.name == name))
        });
        if !resolved && warnings.len() < 100 {
            warnings.push(format!(
                "Unresolved foreign key from {} to {}.",
                tables[&source].name, key.foreign_table
            ));
        }
        foreign_keys.push(SchemaForeignKey {
            source: table_id(&source),
            columns,
            target: target.map_or_else(|| key.foreign_table.to_string(), |parts| table_id(&parts)),
            referenced_columns,
            resolved,
        });
    }
    if tables.is_empty() {
        warnings.push("No supported CREATE TABLE statements found.".into());
    }
    Ok(SchemaGraph {
        tables: tables.into_values().collect(),
        foreign_keys,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dump_copy_and_composite_keys() -> Result<()> {
        let sql = br#"\restrict key
CREATE TABLE public.parent ("A" bigint, b text, PRIMARY KEY ("A", b));
CREATE TABLE public.child (a bigint PRIMARY KEY, b text, c bigint REFERENCES public.child(a));
COPY public.child FROM stdin;
CREATE TABLE ignored (x int);
\.
ALTER TABLE ONLY public.child ADD CONSTRAINT child_parent FOREIGN KEY (a, b) REFERENCES public.parent ("A", b);
INSERT INTO child VALUES (1, 'a; b', 1);
"#;
        let graph = parse_schema(
            &sql[..],
            &ExecutionContext::new(Default::default(), Default::default())?,
        )?;
        assert_eq!(graph.tables.len(), 2);
        assert_eq!(graph.foreign_keys.len(), 2);
        assert!(graph.foreign_keys.iter().all(|key| key.resolved));
        assert_eq!(graph.tables[1].primary_key, ["A", "b"]);
        Ok(())
    }

    #[test]
    fn sqlite_inline_keys_and_incomplete_dump() -> Result<()> {
        let ctx = ExecutionContext::new(Default::default(), Default::default())?;
        let sqlite = b"PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE parent (id INTEGER PRIMARY KEY AUTOINCREMENT);\nCREATE TABLE child (p INTEGER REFERENCES parent);\nCOMMIT;";
        let graph = parse_schema(&sqlite[..], &ctx)?;
        assert!(graph.warnings.is_empty(), "{:?}", graph.warnings);
        assert_eq!(graph.foreign_keys[0].referenced_columns, ["id"]);
        assert!(graph.foreign_keys[0].resolved);
        assert!(parse_schema(&b"COPY orders FROM stdin;\n1"[..], &ctx).is_err());
        assert!(parse_schema(&b"INSERT INTO x VALUES ('unfinished"[..], &ctx).is_err());
        Ok(())
    }
}
