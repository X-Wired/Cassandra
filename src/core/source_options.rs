use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParseErrors {
    #[default]
    Strict,
    Tolerant,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SourceReadOptions {
    pub sheet: Option<String>,
    pub separator: Option<String>,
    pub parse_errors: ParseErrors,
}
impl SourceReadOptions {
    pub fn validate(&self) -> Result<()> {
        if self
            .separator
            .as_ref()
            .is_some_and(|s| s.len() != 1 || matches!(s.as_bytes()[0], 0 | b'\n' | b'\r' | b'"'))
        {
            bail!("Separator must be one byte, excluding quotes, NUL and line endings");
        }
        if self.sheet.as_ref().is_some_and(|s| s.is_empty()) {
            bail!("Sheet name cannot be empty");
        }
        Ok(())
    }
    pub fn separator(&self, default: u8) -> u8 {
        self.separator.as_ref().map_or(default, |s| s.as_bytes()[0])
    }
    pub fn tolerant(&self) -> bool {
        self.parse_errors == ParseErrors::Tolerant
    }
}
