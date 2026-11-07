# Cassandra workbench

## Statistical policy

Pearson uses pairwise-complete observations from the same original rows. Its
means and variances use those same pairs. `CorrelationProfile` adds `defined`
and `pair_counts` matrices; the legacy numeric matrix retains zero placeholders
for unavailable coefficients. Current charts, reports and CLI output use the
availability metadata and display `N/A` rather than interpreting placeholders.

Numeric descriptive statistics use finite observations only. Nulls and non-finite
values are counted separately. Standard deviation requires two observations;
adjusted sample skewness requires three and nonzero variance; corrected sample
excess kurtosis requires four and nonzero variance. The existing Rust numeric
statistics function retains its signature and represents undefined results as
NaN internally; IPC maps them to null and presentation uses `N/A`. Numeric aggregates use f64;
exact describes full-data coverage, not arbitrary-precision arithmetic.

V2 exact profiles expose non-null, null, finite and non-finite counts separately.
Complete numeric aggregates and all quality-rule counts are exact. Quantiles,
duplicates, cardinality and charts in `sample_profile` describe the reproducible
reservoir, never the full dataset. Sampling remains bounded to 50,000 rows and
64 MiB with seed 42; byte-based admission can affect very wide rows.

## Import, SQL and execution

Import inspects a complete schema and returns at most 100 preview rows. Choose
an Excel sheet, a one-byte CSV/TSV separator, and strict or tolerant CSV parsing.
Inspection runs through the bounded job queue and can be cancelled when its
dialog closes or its options change. Very large workbooks can omit the sheet
suggestion list to respect metadata memory limits; a known sheet name can still
be entered explicitly. Excel cached values are read without recalculating formulas.

Catalog aliases are unique SQL identifiers. SQL Lab can attach multiple entries
and append their table/column names to the editor. Every result owns a separate
session. Paging never replaces another feature's preview. Removed, replaced and
superseded sessions are closed; obsolete page responses are ignored.

All six desktop workflows use v2 capabilities, preflight and jobs. Execution
settings expose auto/in_memory/chunked, batch rows and temporary parent. Runtime
memory/disk/concurrency limits retain their existing startup environment settings.
Stages and actual durations are available in terminal reports; preflight pass
counts are estimates, not measured engine counters. Cancellation waits for safe
boundaries and does not roll back completed publications.

CLI options `--sheet`, `--separator` and `--parse-errors strict|tolerant` are global
source defaults and select versioned execution. Pipeline/table `read_options`
override defaults. Original calls without options retain loader compatibility.

```yaml
sources:
  - name: orders
    path: orders.csv
    read_options:
      separator: ";"
      parse_errors: strict
transformations:
  - {action: impute, column: amount, strategy: median}
sink: {path: clean.parquet}
quality: {contract: orders.yaml, mode: enforce}
```

## Pipelines and quality

Pipeline forms cover existing operations, sources, joins, sink options and output
quality gates. Undo/redo preserves transformation order. The canvas represents
the existing sequential model. Advanced JSON keeps incomplete drafts intact;
only Apply JSON updates the configuration. Saving/running uses the applied model.

The contract builder supports all serialized rules, including row_count and
null_ratio_max, and expected schema. Save edited contracts before validation.
Reports retain failures in strict mode and display schema changes separately.
Optional witness rows are bounded to 20 per failed rule and 200 total, with at
most 100 columns and truncated display cells. Uniqueness witnesses are additional
duplicates selected globally, including repeated nulls. Global row-count and
schema checks have explanations instead of fabricated row witnesses. Witness
collection can add scans; bounds apply to retained examples, not computation.

## Projects, snapshots and replay

Create a project in a dedicated folder and use Save workspace to persist its
catalog, query draft, pipeline, contract, execution options and named saved
configurations. Opening a project restores configuration and history, never
active jobs or live sessions. Changed/missing sources have explicit refresh and
locate actions. An old reference run cannot be replayed as unchanged data after
its fingerprints differ.

Projects use version 1 and reject unknown versions without overwriting files:

```text
project.json
runs/<run-id>.json
runs/<run-id>.sample.parquet
snapshots/<sha256>.<original-extension>
```

The global storage preference is in Tauri's application configuration directory.
Each project can inherit it or override it:

- **References** (initial default): keep source paths, precise fingerprints,
  reports and bounded profile samples. Samples support historical comparisons;
  reference runs require unchanged original sources for replay.
- **Snapshots**: stream-copy input files, verify source fingerprints, hash bytes
  with SHA-256 and reuse identical snapshots. Saved runs verify snapshot integrity
  before replay, including when originals have changed. Contracts used by project
  runs are frozen into their recorded options too.

Storage changes affect future runs. Existing snapshots and history are retained.
Configuration saves preserve the current authoritative history. Background runs append
reports under a dedicated project write lock without overwriting newer settings.
History deletion removes known run report/sample files; it never deletes original
data or shared snapshots. Disk/write/cancellation failures preserve the previous
manifest and destination through staging/backup/restore. A run's successful data
operation remains successful if optional history persistence later fails; the
returned report includes that warning. Snapshot capture uses the configured disk
budget and cooperative cancellation. These are operational budgets, not OS limits.

Repeat workflow uses the recorded configuration and the same output paths; inspect
the saved report before using it. Output publication retains normal validation,
quality gates and replacement/restore behavior. References detect changes using
size and modification time, not cryptographic source identity. Exact timestamp
strings accompany legacy numeric timestamps across IPC.

## Hybrid comparison

Compare catalog sources or saved profiles. Reports include source/run provenance,
schema changes, complete row/null counts and numeric aggregates. Distributions
and cardinality describe bounded samples. Numeric comparisons use sample KS
distance and shared histogram edges. Categorical comparisons use the union of
each sample's 20 leading categories plus an indexed Other bucket, distinct from
a literal category named Other. No automatic significance verdict is produced.

```powershell
cargo run -- compare before.csv after.csv --execution-mode chunked --output comparison.json
cargo run -- compare before.csv after.csv --inspect-execution
```

Comparison JSON is version 1. `--output` (or `--run-json`) saves that report.
Inspection returns the two execution plans without running the comparison.

## Verification

Frontend: npm run lint, npm test, npm run build. Vitest/React Testing Library cover
runtime decoding, async job races, late subscription cleanup, session paging,
JSON drafts, undo/redo and project restoration. Cargo root and native desktop
manifests require separate fmt/Clippy/test checks. `node tools/check_backend_wire.mjs`
checks real CLI JSON against the frontend decoders after a Cargo build/test. CI configures Windows, macOS
and Linux checks/builds. Native dialogs, actual WebView interactions and platform
packaging require their own runtime verification; mocked UI tests do not prove them.

On the restricted Windows tool runner, system TEMP can deny even a minimal file
rename. Tests may use an owned workspace temp parent without changing production
publication behavior:

```powershell
New-Item -ItemType Directory -Force target/test-temp | Out-Null
$env:TEMP = (Resolve-Path target/test-temp).Path
$env:TMP = $env:TEMP
cargo test -j 1
```

The large-file benchmark tool remains opt-in. Historical 1.2/5 GB release results
are preserved in backend-benchmarks.json; they are not new measurements of this
change. Re-run the tool against a newly built release binary before making new
performance claims.

Vite excludes src-tauri from its watcher; Tauri owns Rust reloads. This avoids watching locked build executables on Windows.
