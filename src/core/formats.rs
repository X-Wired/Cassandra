use std::fs::File;
use std::io::Read;
use std::path::Path;

/// Supported file formats across Cassandra EDA & DE
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FileFormat {
    Csv,
    Tsv,
    Parquet,
    Ipc,
    Excel,
    Json,
    NdJson,
}

impl FileFormat {
    /// Detect format from file path extension and content inspection
    pub fn detect(path: &Path) -> Option<Self> {
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_lowercase())
            .unwrap_or_default();

        match ext.as_str() {
            "csv" => Some(FileFormat::Csv),
            "tsv" => Some(FileFormat::Tsv),
            "parquet" | "pq" => Some(FileFormat::Parquet),
            "ipc" | "feather" | "arrow" => Some(FileFormat::Ipc),
            "xlsx" | "xls" | "xlsm" | "xlsb" => Some(FileFormat::Excel),
            "ndjson" | "jsonl" => Some(FileFormat::NdJson),
            "json" => {
                // Peek at first non-whitespace character to distinguish NDJSON from standard JSON
                if let Ok(mut file) = File::open(path) {
                    let mut buffer = [0u8; 256];
                    if let Ok(n) = file.read(&mut buffer) {
                        let text = std::str::from_utf8(&buffer[..n]).unwrap_or("");
                        let trimmed = text.trim_start();
                        // If it starts with '{' and has a newline before a closing ']', it's likely NDJSON,
                        // otherwise if it starts with '[' it's a JSON array.
                        if trimmed.starts_with('{') {
                            // Check for newline before closing bracket
                            if let Some(nl) = trimmed.find('\n') {
                                if !trimmed[..nl].contains(']') {
                                    // Check if second line also starts with '{'
                                    let rest = trimmed[nl + 1..].trim_start();
                                    if rest.starts_with('{') {
                                        return Some(FileFormat::NdJson);
                                    }
                                }
                            }
                        }
                    }
                }
                Some(FileFormat::Json)
            }
            _ => {
                // Try checking magic bytes if extension is unknown
                Self::detect_from_magic_bytes(path)
            }
        }
    }

    /// Detect format by inspecting magic bytes
    pub fn detect_from_magic_bytes(path: &Path) -> Option<Self> {
        let mut file = File::open(path).ok()?;
        let mut buffer = [0u8; 8];
        let n = file.read(&mut buffer).ok()?;
        if n >= 4 && &buffer[..4] == b"PAR1" {
            return Some(FileFormat::Parquet);
        }
        if n >= 6 && &buffer[..6] == b"ARROW1" {
            return Some(FileFormat::Ipc);
        }
        None
    }

    /// Whether this format supports lazy scanning (out-of-core evaluation)
    pub fn is_lazy_capable(&self) -> bool {
        matches!(
            self,
            FileFormat::Csv
                | FileFormat::Tsv
                | FileFormat::Parquet
                | FileFormat::Ipc
                | FileFormat::NdJson
        )
    }

    pub fn name(&self) -> &'static str {
        match self {
            FileFormat::Csv => "CSV",
            FileFormat::Tsv => "TSV",
            FileFormat::Parquet => "Parquet",
            FileFormat::Ipc => "Arrow IPC / Feather",
            FileFormat::Excel => "Excel Workbook",
            FileFormat::Json => "JSON",
            FileFormat::NdJson => "NDJSON",
        }
    }

    pub fn default_extension(&self) -> &'static str {
        match self {
            FileFormat::Csv => "csv",
            FileFormat::Tsv => "tsv",
            FileFormat::Parquet => "parquet",
            FileFormat::Ipc => "arrow",
            FileFormat::Excel => "xlsx",
            FileFormat::Json => "json",
            FileFormat::NdJson => "ndjson",
        }
    }
}
