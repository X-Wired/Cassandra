use std::fmt;
use std::path::PathBuf;

#[derive(Debug)]
pub enum CassandraError {
    FileNotFound(PathBuf),
    UnsupportedFormat(String),
    IoError(std::io::Error),
    PolarsError(polars::error::PolarsError),
    ExcelError(String),
    JsonError(String),
    SchemaError(String),
    PipelineError(String),
    FormatParseError(String),
    Other(String),
}

impl fmt::Display for CassandraError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CassandraError::FileNotFound(path) => {
                write!(f, "File not found: '{}'", path.display())
            }
            CassandraError::UnsupportedFormat(ext) => {
                write!(f, "Unsupported file format: '{}'", ext)
            }
            CassandraError::IoError(err) => {
                write!(f, "I/O error: {}", err)
            }
            CassandraError::PolarsError(err) => {
                write!(f, "Polars engine error: {}", err)
            }
            CassandraError::ExcelError(msg) => {
                write!(f, "Excel parse error: {}", msg)
            }
            CassandraError::JsonError(msg) => {
                write!(f, "JSON parse error: {}", msg)
            }
            CassandraError::SchemaError(msg) => {
                write!(f, "Schema error: {}", msg)
            }
            CassandraError::PipelineError(msg) => {
                write!(f, "Pipeline error: {}", msg)
            }
            CassandraError::FormatParseError(msg) => {
                write!(f, "Format parse error: {}", msg)
            }
            CassandraError::Other(msg) => {
                write!(f, "Error: {}", msg)
            }
        }
    }
}

impl std::error::Error for CassandraError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            CassandraError::IoError(err) => Some(err),
            CassandraError::PolarsError(err) => Some(err),
            _ => None,
        }
    }
}

impl From<std::io::Error> for CassandraError {
    fn from(err: std::io::Error) -> Self {
        CassandraError::IoError(err)
    }
}

impl From<polars::error::PolarsError> for CassandraError {
    fn from(err: polars::error::PolarsError) -> Self {
        CassandraError::PolarsError(err)
    }
}

impl From<serde_json::Error> for CassandraError {
    fn from(err: serde_json::Error) -> Self {
        CassandraError::JsonError(err.to_string())
    }
}

impl From<anyhow::Error> for CassandraError {
    fn from(err: anyhow::Error) -> Self {
        CassandraError::Other(err.to_string())
    }
}

pub type Result<T> = std::result::Result<T, CassandraError>;
