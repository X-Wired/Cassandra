//! Exercise process exit codes and filesystem behavior through the actual CLI.
use std::{
    fs,
    path::PathBuf,
    process::{Command, Output},
    time::{SystemTime, UNIX_EPOCH},
};

struct Fixture {
    path: PathBuf,
    parent: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let parent = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target");
        fs::create_dir_all(&parent).unwrap();
        let parent = parent.canonicalize().unwrap();
        let path = parent.join(format!(
            "cli-check-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&path).unwrap();
        fs::create_dir(path.join("temp")).unwrap();
        Self { path, parent }
    }
    fn run(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_cassandra"))
            .args(args)
            .current_dir(&self.path)
            .env("TEMP", self.path.join("temp"))
            .env("TMP", self.path.join("temp"))
            .env("POLARS_MAX_THREADS", "2")
            .output()
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if self.path.parent() == Some(self.parent.as_path())
            && self
                .path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("cli-check-")
        {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}
fn json(output: &Output) -> serde_json::Value {
    let start = output
        .stdout
        .iter()
        .position(|b| *b == b'{')
        .expect("JSON response missing");
    serde_json::from_slice(&output.stdout[start..]).unwrap()
}

#[test]
fn strict_validation_has_real_exit_codes_and_a_retained_report() {
    let fixture = Fixture::new();
    fs::write(fixture.path.join("rows.csv"), "id\n1\n1\n2\n").unwrap();
    fs::write(
        fixture.path.join("rules.yaml"),
        "rules: [{type: unique, column: id}]\n",
    )
    .unwrap();
    let strict = fixture.run(&[
        "validate",
        "rows.csv",
        "--rules",
        "rules.yaml",
        "--strict",
        "--execution-mode",
        "chunked",
        "--run-json",
        "strict.json",
    ]);
    assert_eq!(strict.status.code(), Some(1));
    let response = json(&strict);
    assert_eq!(response["failed"], true);
    assert_eq!(
        response["result"]["validation"]["report"]["failed_rules"],
        1
    );
    assert!(fixture.path.join("strict.json").exists());
    let permissive = fixture.run(&[
        "validate",
        "rows.csv",
        "--rules",
        "rules.yaml",
        "--batch-rows",
        "1",
    ]);
    assert!(
        permissive.status.success(),
        "{}",
        String::from_utf8_lossy(&permissive.stderr)
    );
    assert_eq!(json(&permissive)["failed"], false);
}

#[test]
fn pipeline_contract_failure_preserves_existing_sink() {
    let fixture = Fixture::new();
    fs::write(fixture.path.join("rows.csv"), "id\n1\n1\n").unwrap();
    fs::write(
        fixture.path.join("rules.yaml"),
        "rules: [{type: unique, column: id}]\n",
    )
    .unwrap();
    fs::write(fixture.path.join("existing.parquet"), "previous content").unwrap();
    fs::write(fixture.path.join("pipeline.yaml"),"sources: [{name: data, path: rows.csv}]\nsink: {path: existing.parquet}\nquality: {contract: rules.yaml, mode: enforce}\n").unwrap();
    let output = fixture.run(&["pipeline", "pipeline.yaml", "--run-json", "run.json"]);
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(json(&output)["run"]["error"]["code"], "contract_failed");
    assert_eq!(
        fs::read_to_string(fixture.path.join("existing.parquet")).unwrap(),
        "previous content"
    );
}

#[test]
fn pipeline_multiple_outputs_keep_rules_and_contracts_independent() {
    let fixture = Fixture::new();
    fs::write(fixture.path.join("rows.csv"), "amount\n10\n20\n30\n40\n").unwrap();
    let config = "sources: [{name: data, path: rows.csv}]\ntransformations: [{action: filter, column: amount, op: gte, value: 20}]\nsink: {path: high.parquet}\noutputs:\n - {name: High, path: high.parquet, transformations: [{action: filter, column: amount, op: gte, value: 30}]}\n - {name: Low, path: low.parquet, from_step: 0, transformations: [{action: filter, column: amount, op: lt, value: 20}]}\n";
    fs::write(fixture.path.join("pipeline.yaml"), config).unwrap();
    let success = fixture.run(&[
        "pipeline",
        "pipeline.yaml",
        "--execution-mode",
        "chunked",
        "--run-json",
        "success.json",
    ]);
    assert!(
        success.status.success(),
        "{}",
        String::from_utf8_lossy(&success.stderr)
    );
    let response = json(&success);
    assert_eq!(response["run"]["outputs"].as_array().unwrap().len(), 2);
    assert_eq!(response["run"]["rows_written"], 3);
    assert_eq!(response["result"]["outputs"][0]["rows"], 2);
    assert_eq!(response["result"]["outputs"][1]["rows"], 1);
    assert_eq!(
        response["run"]["configuration"]["config"]["outputs"][0]["compression"],
        "uncompressed"
    );
    let high = fs::read(fixture.path.join("high.parquet")).unwrap();
    let low = fs::read(fixture.path.join("low.parquet")).unwrap();
    fs::write(
        fixture.path.join("rules.yaml"),
        "rules: [{type: row_count, min: 10}]\n",
    )
    .unwrap();
    let gated = config.replace(
        "name: Low,",
        "name: Low, quality: {contract: rules.yaml, mode: enforce},",
    );
    fs::write(fixture.path.join("pipeline.yaml"), gated).unwrap();
    let failure = fixture.run(&["pipeline", "pipeline.yaml", "--run-json", "failure.json"]);
    assert_eq!(failure.status.code(), Some(1));
    assert!(
        json(&failure)["result"]["outputs"]
            .as_array()
            .unwrap()
            .iter()
            .all(|output| output["published"] == false)
    );
    assert_eq!(fs::read(fixture.path.join("high.parquet")).unwrap(), high);
    assert_eq!(fs::read(fixture.path.join("low.parquet")).unwrap(), low);
}

#[test]
fn legacy_row_limit_and_inspection_remain_separate_from_batch_size() {
    let fixture = Fixture::new();
    fs::write(fixture.path.join("rows.csv"), "id\n1\n2\n3\n4\n").unwrap();
    let help = fixture.run(&["--help"]);
    assert!(help.status.success());
    let help = String::from_utf8_lossy(&help.stdout);
    assert!(help.contains("--execution-mode"));
    assert!(help.contains("--batch-rows"));
    assert!(help.contains("--chunksize"));
    let limited = fixture.run(&["eda", "rows.csv", "--chunksize", "2", "--batch-rows", "1"]);
    assert!(
        limited.status.success(),
        "{}",
        String::from_utf8_lossy(&limited.stderr)
    );
    assert_eq!(json(&limited)["result"]["profile"]["row_count"], 2);
    let inspect = fixture.run(&[
        "convert",
        "rows.csv",
        "absent.parquet",
        "--inspect-execution",
    ]);
    assert!(inspect.status.success());
    assert_eq!(json(&inspect)["resolved_mode"], "in_memory");
    assert!(!fixture.path.join("absent.parquet").exists());
    let invalid = fixture.run(&["convert", "rows.csv", "absent.parquet", "--batch-rows", "0"]);
    assert_eq!(invalid.status.code(), Some(1));
    assert!(!fixture.path.join("absent.parquet").exists());
}

#[test]
fn conversion_preserves_directory_targets_and_legacy_arrow_names() {
    let fixture = Fixture::new();
    fs::write(fixture.path.join("rows.csv"), "id\n1\n2\n").unwrap();
    fs::create_dir(fixture.path.join("existing")).unwrap();
    fs::write(fixture.path.join("existing/sentinel"), "preserve").unwrap();
    let rejected = fixture.run(&["convert", "rows.csv", "existing", "--batch-rows", "1"]);
    assert_eq!(rejected.status.code(), Some(1));
    assert_eq!(json(&rejected)["run"]["error"]["code"], "invalid_options");
    assert_eq!(
        fs::read_to_string(fixture.path.join("existing/sentinel")).unwrap(),
        "preserve"
    );
    fs::create_dir_all(fixture.path.join("inputs/nested")).unwrap();
    fs::write(fixture.path.join("inputs/nested/rows.csv"), "id\n1\n2\n").unwrap();
    let converted = fixture.run(&[
        "convert",
        "inputs",
        "output",
        "--to",
        "IPC",
        "--batch-rows",
        "1",
    ]);
    assert!(
        converted.status.success(),
        "{}",
        String::from_utf8_lossy(&converted.stderr)
    );
    assert!(fixture.path.join("output/nested/rows.arrow").exists());
}
