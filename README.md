# 📊 Cassandra EDAS (Exploratory Data Analysis Script)

> A Rust command-line tool for exploratory data analysis and data engineering,
> with a separate Python edition retained for legacy use. The Rust CLI reads
> tabular formats, profiles data, runs SQL and validation contracts, and
> supports ETL pipelines and format conversion.

---

## 🦀 Rust Edition (High Performance with Polars)

The tool has been converted to native Rust powered by **Polars** (the blazingly fast Arrow-based DataFrame library, serving as Rust's high-performance equivalent to Pandas) and **Plotters** for rendering visualizations.

### Build and Run with Cargo

```bash
# Run internal unit tests
cargo run -- --run-tests

# Run full EDA on a dataset
cargo run -- path/to/dataset.csv

# Run EDA and save visualizations and an automated HTML report
cargo run -- path/to/dataset.csv --save-plots plots/ --run-report report.html

# Compile release binary for maximum speed
cargo build --release
./target/release/cassandra path/to/dataset.csv
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the module overview, runtime data
flow, configuration formats, and development guide.

On Windows, run `./build.ps1` from PowerShell to build the release CLI and
desktop application. The script writes `bin/cassandra.exe` and
`bin/cassandra-desktop.exe`. The desktop executable includes the frontend and
runs without a development server. Building requires Rust, Node.js and the
Windows Tauri prerequisites.

### Supported Formats (Rust)
- **CSV & TSV**: Native parsing via Polars; `--chunksize N` intentionally reads only the first N rows. Use `--batch-rows N` for complete-file batches.
- **Parquet, Arrow IPC / Feather, and NDJSON**: Lazy scanner support where available.
- **Excel (`.xlsx`, `.xls`, `.xlsm`, `.xlsb`)**: Read directly via Calamine into Polars DataFrames with automatic type inference.
- **JSON**: Structured JSON array-of-objects and column-oriented JSON into Polars DataFrames.

### Backend v2: complete-file batches and quality gates

The CLI automatically selects batches above **1,000,000,000 bytes**, including
known expanded Excel/Parquet sizes. Small-file commands keep their legacy
presentation. New execution options select a versioned JSON workflow response:

```bash
cargo run -- convert large.csv output.parquet --compression zstd --run-json run.json
cargo run -- eda data.csv --execution-mode chunked --batch-rows 32768
cargo run -- pipeline pipeline.yaml --inspect-execution
```

Modes are `auto`, `in_memory`, and `chunked`. `--temp-dir` selects Cassandra's
temporary parent. Chunked EDA separates exact full-data aggregates from a
reproducible sample; sampled duplicates/cardinality are never presented as full
counts. JSON and modern Excel have incremental normalization readers. Large
legacy `.xls` files require conversion. Exact pipeline medians, winsorization,
mode and deduplication use global computation with disk support.

Pipelines can validate their transformed result before publishing:

```yaml
quality:
  contract: contracts/orders.yaml
  mode: enforce # report publishes while retaining violations
```

Failed enforced contracts retain a useful report and leave the previous sink
intact. The desktop consumes native v2 workflows through a typed, runtime-validated bridge. See [the backend-to-GUI handoff](docs/BACKEND_GUI_HANDOFF.md)
for DTOs, resource settings, compatibility, actual limitations and verification.

Run the opt-in large-file checks after `cargo build --release` with
`python tools/benchmark_backend.py --executable target/release/cassandra.exe --profile release`;
they are separate from unit tests.
Measured 1.2 GB / 5 GB results and full execution reports are recorded in
[the verification handoff](docs/BACKEND_GUI_HANDOFF.md#resultados-medidos-12-gb-y-5-gb).

---

## 🐍 Python Edition

### Requirements

Install Python dependencies:

```bash
pip install -r requirements.txt
```

### Usage

```bash
python Cassandra.py path/to/your/data.csv
```

---

## Command-Line Options

The Rust EDA command supports these legacy flags:

| Flag                | Description |
|---------------------|-------------|
| `--run-overview`    | Show dataset info (shape, columns, head/tail, null counts, missing values %) |
| `--run-stats`       | Show descriptive stats (mean, std, min, quartiles, max), skewness, kurtosis, and duplicates |
| `--run-plots`       | Generate correlation heatmap and additional visualizations |
| `--save-plots DIR`  | Save plots to a directory instead of displaying/skipping them |
| `--chunksize N`     | Read only the first N rows; independent of processing batch size |
| `--run-report FILE` | Output an automated HTML EDA report |
| `--run-tests`       | Run internal test suite and exit |

---

## Command Reference

Run these from the repository root. The `--` after `cargo run` separates Cargo's
options from Cassandra's command-line arguments.

~~~bash
# Build and test the Rust application
cargo build
cargo test

# Legacy EDA syntax (runs the full analysis by default)
cargo run -- data/orders.csv
cargo run -- data/orders.csv --run-overview --run-stats
cargo run -- data/orders.csv --run-plots --save-plots output/plots
cargo run -- data/orders.csv --run-report output/report.html

# EDA subcommand; can create a static report, an interactive report, or both
cargo run -- eda data/orders.parquet --report output/summary.html
cargo run -- eda data/orders.parquet --interactive-report output/dashboard.html
cargo run -- eda data/orders.parquet --save-plots output/plots --interactive-report output/dashboard.html

# SQL against a preloaded file or a file path in a FROM clause
cargo run -- query "SELECT COUNT(*) AS rows FROM data" --file data/orders.csv
cargo run -- query "SELECT status, COUNT(*) FROM 'data/orders.parquet' GROUP BY status"
cargo run -- query "SELECT * FROM data LIMIT 100" --file data/orders.csv --output output/sample.csv
cargo run -- query "SELECT * FROM data" --file data/orders.csv --output output/orders.parquet

# Contract validation; --strict returns exit code 1 for a failed rule or schema check
cargo run -- validate data/orders.csv --rules contracts/orders.yaml --strict

# Run a YAML ETL pipeline
cargo run -- pipeline pipelines/daily-orders.yaml

# Convert one file or recursively convert a directory tree
cargo run -- convert data/orders.csv output/orders.parquet --to parquet --compression zstd
cargo run -- convert raw/ processed/ --to parquet --compression snappy
cargo run -- convert raw/ lake/ --to parquet --partition-by year,region

# Run the Rust test suite or the built-in test command
cargo test
cargo run -- --run-tests

# Inspect top-level or subcommand options
cargo run -- --help
cargo run -- validate --help
~~~

Supported `convert --to` targets are `parquet`, `ipc` (also `arrow`), and
`csv`. Compression applies to Parquet output and accepts `snappy`, `zstd`, or
`uncompressed`. Partitioning is Parquet-only.

---

## Examples

### 1. Run full EDA:
```bash
cargo run -- data/myfile.csv
```

### 2. Only show overview:
```bash
cargo run -- data/myfile.csv --run-overview
```

### 3. Run overview + plots and save them:
```bash
cargo run -- data/myfile.csv --run-overview --run-plots --save-plots outputs/
```

### 4. Generate an automated HTML report:
```bash
cargo run -- data/myfile.csv --run-report eda_report.html
```

### 5. Handle large CSVs with chunking:
```bash
cargo run -- data/large_dataset.csv --chunksize 100000
```

### 6. Run internal test suite:
```bash
cargo run -- --run-tests
```

### 7. Query datasets with SQL:
```bash
# Files named directly after FROM/JOIN are registered as transient SQL tables
cargo run -- query "SELECT department, COUNT(*) FROM 'data/employees.parquet' GROUP BY department"

# Preload one file as the `data` table; results print as a terminal table
cargo run -- query "SELECT COUNT(*) AS rows FROM data" --file data/myfile.csv

# Register multiple datasets under explicit table names
cargo run -- query "SELECT department, COUNT(*) FROM employees GROUP BY department" --table employees=data/employees.parquet

# Save query results as CSV or Parquet (the output extension selects the format)
cargo run -- query "SELECT * FROM data LIMIT 100" --file data/myfile.csv --output outputs/sample.csv
cargo run -- query "SELECT * FROM data" --file data/myfile.csv --output outputs/sample.parquet
```

### 8. Validate a dataset against a contract

`--rules` accepts JSON or YAML. The optional `schema` mapping checks for missing,
unexpected, and changed-type columns. Rule failures are reported as JSON; add
`--strict` to return exit code 1 when a rule or schema check fails.

```yaml
# contracts/orders.yaml
schema:
  order_id: int64
  amount: float64
  status: string
rules:
  - type: not_null
    column: order_id
  - type: unique
    column: order_id
  - type: min_value
    column: amount
    value: 0
  - type: regex
    column: status
    pattern: "^(open|closed)$"
  - type: allowed_set
    column: status
    values: [open, closed]
```

```bash
cargo run -- validate data/orders.csv --rules contracts/orders.yaml --strict
```

Supported rules are `not_null`, `unique`, `min_value`, `max_value`, `regex`,
`allowed_set`, `row_count` (inclusive optional `min`/`max`), and
`null_ratio_max` (`column`, `value` from 0 to 1). Nulls are ignored by value rules unless `not_null` is also
specified.

### 9. Run a YAML ETL pipeline

Source paths and the sink path are resolved relative to the pipeline file.
Joins support `inner`, `left`, and `full`; omit `how` for an inner join.

```yaml
name: daily-orders
sources:
  - name: orders
    path: orders.csv
  - name: customers
    path: customers.parquet
joins:
  - left: orders
    right: customers
    on: [customer_id]
    how: left
transformations:
  - action: filter
    column: amount
    op: gt
    value: 0
  - action: cast
    column: amount
    to: float64
  - action: impute
    column: amount
    strategy: median
  - action: winsorize
    column: amount
    lower: 0.01
    upper: 0.99
  - action: derive
    column: amount_with_tax
    expression: amount * 1.16
sink:
  path: output/orders.parquet
  compression: zstd
  partition_by: [region]
```

Available transformations include structured filters (`eq`, `ne`, `gt`, `gte`,
`lt`, `lte`), casts, SQL-style derived expressions, Winsorization, null
imputation (`constant`, `mean`, `median`, `mode`), `drop_nulls`,
`drop_duplicates`, and `limit`. Winsorization defaults to the 1st and 99th
percentiles. The sink writes Snappy, Zstd, or uncompressed Parquet in
Hive-style directories when partition columns are configured.

```bash
cargo run -- pipeline pipelines/daily-orders.yaml
```

### 10. Convert one file or a directory tree

Directory inputs are converted recursively, preserving relative paths and
changing each file extension to the target format. Parquet supports compression
and partitioning; partitioned file inputs use the output path as a directory.

```bash
cargo run -- convert raw/ processed/ --to parquet --compression zstd
cargo run -- convert raw/orders.csv processed/orders/ --to parquet --partition-by region
```

### 11. Generate a self-contained interactive EDA report

The report embeds responsive SVG charts and needs no CDN or network connection.

```bash
cargo run -- eda data/orders.parquet --interactive-report reports/orders.html
```

---

## Output Plots

If `--save-plots DIR` is specified:

- `correlation_heatmap.png` – Matrix heatmap with coolwarm gradient and annotated correlation coefficients
- `[feature]_distribution.png` – Binned histogram distribution for each numerical feature
- `[feature]_boxplot.png` – Boxplot showing median, IQR quartiles, whiskers, and outlier points
- `pairplot.png` – Multi-panel feature scatter matrix (for datasets with $\ge 2$ numerical features and < 5,000 rows)
- `missing_values_matrix.png` – Visual completeness matrix showing data presence vs. nulls across rows and columns

---

## Contribution

Feel free to fork, improve, or extend the script. Pull requests are welcome!


## Desktop workbench improvements

The GUI now supports multiple named datasets, explicit import options, v2
execution settings, independent SQL/EDA/pipeline previews, visual pipeline and
contract editors, hybrid dataset comparisons, and saved local projects. Storage
is configurable globally and per project: source references or complete verified
snapshots. Saved profiles retain bounded samples for comparisons after restart.

```powershell
cargo run -- eda data.csv --separator ";" --parse-errors strict
cargo run -- eda workbook.xlsx --sheet Orders
cargo run -- compare previous.parquet current.parquet --execution-mode chunked --output comparison.json

cd apps/desktop
npm ci
npm run lint
npm test
npm run build
npm run tauri dev
```

Pearson now preserves row alignment when values are missing. Asymmetry and
sample excess kurtosis use corrected formulas. Undefined statistics display
`N/A`; profiles distinguish actual nulls from non-finite numeric values.

See [the workbench guide](docs/WORKBENCH_GUIDE.md) for storage, replay, IPC
additions, limitations, tests and the Windows sandbox TEMP workaround.
