pub mod de_tests;
pub mod eda_tests;

use anyhow::Result;

pub fn run_tests() -> Result<()> {
    eda_tests::run_all()?;
    de_tests::run_all()?;
    Ok(())
}
