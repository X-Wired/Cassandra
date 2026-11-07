# Rust and Native Adapter Patterns

Use this reference for use-case extraction, CLI/native integration, job changes,
and backend verification. Read [the architecture](../../../../ARCHITECTURE.md)
for current modules, commands, wire naming, limits, and lifecycle behavior. Inspect
the affected source before using a pattern; examples are guidance, not APIs
already added to Cassandra.

## A shared use case with two adapters

For a new workflow, identify its request, reusable operation, result, native
side effects, and adapter-specific presentation. Reuse an existing application
operation when it already expresses the workflow.

For example, if a task calls for extracting contract validation into a cohesive
module, the existing validation behavior can become the following use case in
`src/app/validation.rs`, declared with `pub mod validation;` from the existing
`app.rs`. Move the orchestration rather than retaining a second implementation:
`CassandraApp::validate` can delegate here to preserve its public API. This is an
illustration of introducing a use case, not a requirement to rename validation.

```rust
use anyhow::Result;
use std::path::PathBuf;

use crate::{
    app::ValidationResult,
    core::loader::load_data,
    engine::quality::{Contract, QualityEngine},
};

pub struct ValidateRequest {
    pub dataset_path: PathBuf,
    pub rules_path: PathBuf,
    pub strict: bool,
}

pub fn validate_dataset(request: &ValidateRequest) -> Result<ValidationResult> {
    let frame = load_data(&request.dataset_path, None)?;
    let contract = Contract::from_file(&request.rules_path)?;
    let report = QualityEngine::verify_contract(&frame, &contract)?;
    Ok(ValidationResult {
        failed: request.strict && !report.all_passed,
        report,
        strict: request.strict,
    })
}
```

In the existing CLI validation branch, import the new request/use case, map the
existing Clap values, print the report, and retain the strict exit behavior:

```rust
let result = validate_dataset(&ValidateRequest {
    dataset_path: filepath,
    rules_path: rules,
    strict,
})?;
println!("{}", serde_json::to_string_pretty(&result.report)?);
if result.failed {
    std::process::exit(1); // CLI boundary only, matching the existing contract.
}
```

In the desktop adapter, retain the existing command name and arguments. Import
the same use case/request; reuse existing `DesktopState`, `check_cancel`, and
`to_value` helpers. The worker returns the entire `ValidationResult`, including
`failed`, because the current job manager uses it to retain reports on failure:

```rust
#[tauri::command]
fn start_validation(
    dataset_path: std::path::PathBuf,
    rules_path: std::path::PathBuf,
    strict: bool,
    app: tauri::AppHandle,
    state: tauri::State<'_, DesktopState>,
) -> Result<String, IpcError> {
    let request = ValidateRequest { dataset_path, rules_path, strict };
    state.jobs.start(&app, "validation", "Checking data contract", move |cancel| {
        check_cancel(&cancel)?;
        to_value(validate_dataset(&request)?)
    })
}
```

This preserves the JavaScript call with top-level `datasetPath`, `rulesPath`, and
`strict`. It does not introduce a nested `request` wire argument or improve
cancellation beyond the existing pre-execution check. A separate change to
cancellation must define its safe boundaries and result/artifact ownership.

Test the shared function's strict/non-strict outcomes, its error paths, the
delegating public method, and both adapter mappings when doing such an extraction.
Do not require a Tauri runtime to test data-quality computation.

## Native work, failure, and resources

- Clone the handle/frame needed under a short lock, release the guard, and then
  compute. A Polars frame clone may share buffers; inspect downstream operations
  before assuming either zero cost or a full deep copy.
- Reuse current native workers for heavy operations. If changing scheduling,
  choose concurrency and retention from expected memory/CPU use and Polars'
  internal parallelism. A new async signature is not a concurrency limit.
- For a new job, define its kind, result DTO, status/stage changes, recoverable
  errors, cancellation checkpoints, and any created session or output ownership.
  Return an immediate start error when the worker cannot start, and ensure the
  recorded job is not left permanently queued.
- Keep a terminal state terminal. A cancellation request can race completion;
  report the outcome actually reached and retain useful reports on contract
  failure. Do not change the existing job wire shape without updating consumers.
- Avoid serializing full frames, unbounded logs, or repeated profile payloads
  through progress events. Keep control events small. Consider Tauri channels
  for an actual ordered streaming requirement instead of repurposing job events.
- Check cancellation before expensive phases and before avoidable side effects
  when the workflow supports it. Define what remains if cancellation arrives
  after a file write. Remove sessions that were created but cannot be delivered
  to a consumer; listener cleanup alone cannot release backend state.
- Handle user/data failures with `Result`. Preserve existing typed errors and
  source chains; add useful operation/path context without dumping dataset
  contents. Match error variants/codes, not human-readable message text.

## Extending the data engine

| Task | Implementation route | Behavioral checks |
| --- | --- | --- |
| New quality rule | Add the Serde rule variant and evaluation in the quality engine; expose via existing validation use case | JSON/YAML parsing, pass/fail, null policy, missing column, strict/non-strict outcomes |
| New format | Update detection plus eager/lazy readers as supported; reuse sinks for outputs | Extension/signature behavior, malformed/empty input, supported round trip, parity across callers |
| New pipeline action | Extend the tagged `action` enum and execution; coordinate the frontend editor | Existing documents still parse, order preserved, invalid parameters, relative paths, sink behavior |
| Query/export change | Keep query planning in SQL and shared orchestration; write through sinks | Result values, table/path errors, chosen output format, bounded IPC preview |

Keep syntax and semantic rules in the engine/application boundary so both
adapters agree. Add domain types when they prevent concrete invalid states;
preserve string-based wire/config values through explicit mappings if needed.
Do not add a duplicate parser, engine, or writer for the desktop.

For memory-sensitive work, trace scan -> transformations -> collect -> cache ->
serialization. Eagerly loaded JSON/Excel wrapped in a lazy frame remain eager
loads. Use representative measurements before promising out-of-core execution,
adding caches, or increasing worker counts. Avoid full-dataset performance tests
in ordinary unit suites.

## Naming and module boundaries

Prefer `validate_contract`, `preview`, `PipelineSource`, and `QueryRequest` to
names such as `process_data`, `CommonManager`, or `handle_stuff`. Follow idiomatic
`as_`/`to_`/`into_` conversion names and Rust acronym casing (`SqlEngine`, not
`SQLEngine`). Use the narrowest useful visibility, document public behavior and
units where ambiguous, and keep boundary conversions explicit. Preserve existing
public names when a rename is outside the task.

## Verification selection

Run from the repository root unless stated otherwise:

```bash
# Shared library / CLI changes
cargo fmt --all -- --check
cargo clippy --all-targets
cargo test

# Native adapter / jobs changes: separate crate
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml

# Relevant CLI smoke checks
cargo run -- --help
cargo run -- --run-tests
```

Select relevant tests before broadening. Use unique temporary directories for
data/output fixtures and clean up resources. `src/tests` also supports the public
`--run-tests` flow; do not unconditionally gate that entire module behind
`cfg(test)`. A test of a helper alone does not prove the process exit code: use a
CLI invocation when changing CLI exit behavior. Cover preview bounds/end-of-data,
closed sessions, failed contracts with retained reports, cancellation at supported
boundaries, and worker errors when those areas change. Report baseline lint
failures without fixing unrelated code or introducing blanket suppressions.

For IPC changes, also run `npm run build` from `apps/desktop` and exercise the
affected native workflow. Cargo compilation does not establish frontend contract
compatibility. Packaging is platform-specific and is warranted for packaging
changes, not every Rust helper edit. Use `--offline` only if dependencies are
cached. Do not claim a command ran when describing a proposed check.

## Primary references

- [Rust API naming](https://rust-lang.github.io/api-guidelines/naming.html)
- [Tauri command execution and errors](https://v2.tauri.app/develop/calling-rust/)
- [Tauri events and channels](https://v2.tauri.app/develop/calling-frontend/)
- [Tauri capabilities and application commands](https://v2.tauri.app/security/capabilities/)

Use documentation compatible with the versions in the current manifests. These
links support the patterns; the repository defines Cassandra's actual contract.
