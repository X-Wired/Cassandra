//! Discover importable quality contracts within a project/source folder.
use super::*;

pub fn discover_quality_contracts(root: &Path) -> Result<Vec<PathBuf>> {
    if !root.is_absolute() {
        bail!("The contract folder must be absolute");
    }
    let root = fs::canonicalize(root).context("Opening the contract folder")?;
    if !root.is_dir() {
        bail!("The contract root must be a folder");
    }
    let mut pending = vec![root];
    let mut contracts = Vec::new();
    while let Some(folder) = pending.pop() {
        for entry in
            fs::read_dir(&folder).with_context(|| format!("Reading {}", folder.display()))?
        {
            let entry = entry?;
            let kind = entry.file_type()?;
            let path = entry.path();
            if kind.is_dir() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if !name.starts_with('.')
                    && !["target", "node_modules", "bin", "runs", "snapshots"]
                        .contains(&name.as_str())
                {
                    pending.push(path);
                }
            } else if kind.is_file()
                && path.extension().is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml")
                })
            {
                let valid = fs::read_to_string(&path).ok().and_then(|text| serde_yaml::from_str::<serde_yaml::Value>(&text).ok())
                    .and_then(|value| value.as_mapping().map(|mapping| mapping.keys().any(|key| matches!(key, serde_yaml::Value::String(name) if name == "schema" || name == "rules"))))
                    .unwrap_or(false);
                if valid && Contract::from_file(&path).is_ok() {
                    contracts.push(path);
                }
            }
        }
    }
    contracts.sort_by_key(|path| path.to_string_lossy().to_lowercase());
    Ok(contracts)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovers_valid_quality_yaml_without_build_artifacts_or_pipeline_files() -> Result<()> {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("contracts-{}", crate::execution::unique_id()));
        fs::create_dir_all(root.join("contracts"))?;
        fs::create_dir_all(root.join("runs"))?;
        fs::write(root.join("a.yaml"), "schema:\n  id: int64\nrules: []\n")?;
        fs::write(
            root.join("contracts/b.YML"),
            "rules:\n  - type: not_null\n    column: id\n",
        )?;
        fs::write(root.join("runs/retained.yaml"), "rules: []\n")?;
        fs::write(
            root.join("pipeline.yaml"),
            "sources: []\ntransformations: []\n",
        )?;
        fs::write(root.join("broken.yaml"), "rules: [ invalid")?;
        let paths = discover_quality_contracts(&root)?;
        assert_eq!(
            paths,
            vec![
                fs::canonicalize(root.join("a.yaml"))?,
                fs::canonicalize(root.join("contracts/b.YML"))?
            ]
        );
        assert!(discover_quality_contracts(Path::new("relative")).is_err());
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
