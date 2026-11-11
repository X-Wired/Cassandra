# Cassandra

Cassandra is a desktop app for exploring, checking and preparing data on your
computer. Open a spreadsheet or data file, spot missing values and duplicates,
make charts, and export the results. For recurring work, save a project with your
files, settings and run history. Your data stays on your device.

[How to install](#how-to-install) · [How to use](#how-to-use) ·
[What you can do](#what-you-can-do) · [Technical reference](#technical-reference)

## How to install

### Windows

Download `cassandra-desktop.exe` for Windows x64 and double-click it to open
Cassandra. The optional command-line tool is available as `cassandra.exe`.
[GitHub Releases](https://github.com/X-Wired/Cassandra/releases/latest)

To build the app, get a copy of this repository and open PowerShell in the folder
that contains `build.ps1`. Install the [build prerequisites](#build-prerequisites),
then run the build script and open the app.

```powershell
.\build.ps1
.\bin\cassandra-desktop.exe
```

The script puts the desktop app and the optional command-line tool
(`cassandra.exe`) in `bin/`.

### macOS and Linux

Install the [build prerequisites](#build-prerequisites) for your system. Start in
the Cassandra folder and build the desktop package.

```bash
cd apps/desktop
npm ci
npm run build:tauri
```

Open the app bundle or install the package from the location printed at the end
of the build.

## How to use

### Analyze your first file

1. Open Cassandra. On the welcome screen, select **Or just open a single file**
   and choose a CSV, Excel workbook or another supported file.
2. In **Inspect and import source**, choose a sheet or change the separator if
   needed. Click **Inspect source**, check the preview, then click **Open file**.
3. In **EDA**, use **Overview** to check the data preview, missing values and
   summary statistics. Switch to **Explore** for charts. Use **Configure chart**
   to choose columns or add series, and **Plot data** to switch between a sample
   and **All · every row**.
4. To save your findings, open **Convert → Reports & charts**. Choose the dataset,
   an **Interactive dashboard** or **Static summary**, and a report folder. Pick
   a chart folder if you also want PNGs, then click **Generate EDA**. Open the HTML
   report in a browser. It works offline.

To chart part of a file, select cells in **Data preview** and set **Plot input**
to **Current selection**. To reuse that range elsewhere, right-click it and
choose **Add as a source** or **Add as a sample**. Cassandra saves the selection
as a new Parquet file and adds it to your list of datasets.

### Work with several files

Choose **Create project** and select a dedicated folder. Add files or folders
from **Overview**, or drop them onto **Project data**. Give the datasets names
so you can find them in EDA, SQL Lab, Data Quality and Pipelines. Use
**All · compare all datasets** in EDA to chart several sources side by side.

Projects keep your settings and run history. **References** points to your
original files. Choose **Snapshots** when you want saved runs to keep copies of
their inputs for replay. The welcome screen lists your three recent projects,
and Cassandra tries to reopen the last one at startup. Choose **Skip reopening**
to start somewhere else.

To bring in database tables, select **Add database** in **Project data**. Connect
to PostgreSQL or open a local SQLite file read-only, inspect its tables, and
import the ones you need. Cassandra stores each imported table as a local
Parquet-backed project source; refresh a connected source when you want to read
the database again. PostgreSQL passwords stay in the session unless you choose
**Remember password**, which uses the operating system credential store. Project
files keep connection details but never contain passwords.

You can also add a `.sql` file to **Project data** and open **View diagram** to
inspect its declared tables, columns and keys in EDA's **Entity relationships**
view. Cassandra parses the schema statements without executing the script.

## What you can do

| If you want to… | Open |
| --- | --- |
| Import tables from PostgreSQL or SQLite into a project | **Project data → Add database**. Select tables to create local sources, then refresh a source when you need current database values. |
| See tables and keys declared in a SQL script | Add a `.sql` file to **Project data**, then open its diagram in EDA. Cassandra reads schema declarations without running the script. |
| See distributions, missing values or relationships between columns | **EDA**. Browse the data, expand its preview, select a range across pages, or build a chart with several series. |
| Filter, group or join files using SQL | **SQL Lab**. Attach your datasets as tables, run a query, scroll through the results and export them. |
| Check that IDs are unique or that required values are present | **Data Quality**. Create or pick a saved set of rules, then use **Save & validate** to see which checks failed and why. |
| Repeat the same cleanup or export every time new data arrives | **Pipelines**. Arrange steps visually, configure one or more outputs and choose whether failed quality checks should block them. |
| See what changed between two deliveries | **Compare**. Pick two files or a saved profile and inspect changes in columns, counts and distributions. |
| Turn a folder of CSVs into Parquet or save a report | **Convert**. Choose the input, output format and destination. |
| Check progress or stop a long run | **Record**. View queued and running jobs, request cancellation and open run reports. |

**Files you can open** include Excel (`.xlsx`, `.xlsm`, `.xlsb`, `.xls`), CSV,
TSV, Parquet, JSON, JSON Lines and Arrow/Feather. **Convert** writes CSV,
Parquet and Arrow IPC.

### Use the command line

If you built Cassandra on Windows, run the optional terminal tool from the
Cassandra folder. Replace `orders.csv` with the path to your file.

```powershell
.\bin\cassandra.exe "C:\data\orders.csv"
.\bin\cassandra.exe eda "C:\data\orders.csv" --interactive-report "C:\data\orders.html"
.\bin\cassandra.exe --help
```

## Technical reference

### Build prerequisites

- **Rust and Cargo** with support for edition 2024.
- **Node.js and npm** for the desktop app. CI uses Node.js 24.
- **Platform dependencies** for desktop builds, including Microsoft C++ Build
  Tools and WebView2 on Windows. [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

Use `npm run tauri dev` in `apps/desktop` to run the app in development mode.
The Windows script builds two release executables and embeds the frontend in the
app. To build only the CLI on any platform, run `cargo build --locked --release`
from the repository root. The default output is `target/release/cassandra`
(`cassandra.exe` on Windows).

### CLI examples

From the repository root, `cargo run --` passes the remaining arguments to
Cassandra. The same arguments work with the compiled executable.

```bash
# Profile a file or pick an Excel sheet
cargo run -- eda data/orders.csv --separator ";" --parse-errors strict
cargo run -- eda data/workbook.xlsx --sheet Orders

# Export a static HTML report, an interactive report and PNG charts
cargo run -- eda data/orders.parquet --report summary.html --interactive-report dashboard.html --save-plots plots

# Query a single file, or register several named tables with --table NAME=FILE
cargo run -- query "SELECT status, COUNT(*) FROM data GROUP BY status" --file data/orders.csv
cargo run -- query "SELECT * FROM orders LIMIT 100" --table orders=data/orders.parquet --output sample.csv

# Validate, run a pipeline, convert a folder tree and compare two deliveries
cargo run -- validate data/orders.csv --rules contracts/orders.yaml --strict
cargo run -- pipeline pipelines/daily-orders.yaml --run-json run.json
cargo run -- convert raw/ processed/ --to parquet --compression zstd
cargo run -- compare data/before.parquet data/after.parquet --output comparison.json
```

Legacy EDA syntax accepts a file directly with `--run-overview`, `--run-stats`,
`--run-plots`, `--save-plots` and `--run-report`. `--run-tests` runs the built-in
Rust suites. SQL also accepts file paths in `FROM`/`JOIN`. Export formats are
chosen by extension (`.csv`, `.parquet`, `.ipc` or `.arrow`). Directory conversion
keeps relative paths. Parquet supports Snappy, Zstd, uncompressed output and
Hive-style partitioning via `--partition-by`. Use a dedicated destination for a
partitioned export because publication replaces the whole output directory.

### Contracts and pipelines

Contracts are JSON or YAML. They can declare an expected `schema` and rules such
as `not_null`, `unique`, `min_value`, `max_value`, `regex`, `allowed_set`,
`row_count` and `null_ratio_max`. `--strict` exits with code 1 for failed checks
and retains the report. Desktop validation can show bounded examples of failed
rows. Data Quality discovers valid YAML contracts in the project or source
folder and can import a separate contract file.

```yaml
# contracts/orders.yaml
rules:
  - {type: not_null, column: order_id}
  - {type: unique, column: order_id}
  - {type: min_value, column: amount, value: 0}
  - {type: row_count, min: 1}
```

```yaml
# pipelines/daily-orders.yaml
sources:
  - name: orders
    path: ../data/orders.csv
transformations:
  - {action: cast, column: amount, to: float64}
  - {action: filter, column: amount, op: gt, value: 0}
  - {action: drop_duplicates, columns: [order_id]}
sink:
  path: ../output/orders.parquet
  compression: zstd
quality:
  contract: ../contracts/orders.yaml
  mode: enforce
```

Paths resolve relative to the pipeline file. Pipelines support inner, left and
full joins, filters, casts, derived columns, imputation, Winsorization, null
removal, deduplication and limits. The desktop editor offers a visual flow, an
ordered recipe, undo/redo and advanced JSON for imported joins. JSON drafts take
effect when you select **Apply JSON**.

Optional `outputs` define named branches, each with a sink, a shared step prefix
(`from_step`), branch operations and a quality gate. `enforce` blocks publication
of all outputs if any enforced gate fails. `report` retains violations and
allows publication. Once writes begin, each output is published independently.

### Large files and statistics

| Option | Behavior |
| --- | --- |
| `--execution-mode auto` | Uses chunked execution when source totals or known expanded sizes exceed 1,000,000,000 bytes. |
| `--execution-mode in_memory` or `chunked` | Selects the processing mode explicitly. |
| `--batch-rows N` | Sets the processing batch size. Default is 65,536 rows. |
| `--chunksize N` | Limits EDA to the first N rows. |
| `--temp-dir DIR` | Sets the parent folder for temporary files. |
| `--inspect-execution` | Estimates the required work before execution. |
| `--run-json FILE` | Saves the versioned result and run report. For `compare`, it saves the comparison report. |

V2 reads CSV/TSV, JSON and modern Excel incrementally where needed. Large legacy
`.xls` workbooks require conversion. Chunked pipelines compute medians,
quantiles, mode and deduplication across the full input using temporary disk
space. Chunked SQL rejects plans it cannot execute with bounded processing.
The runtime reads memory, temporary storage and job limits from environment
settings. Cancellation takes effect at supported processing boundaries.
[Backend execution and resource limits](docs/BACKEND_GUI_HANDOFF.md)

Profiles separate full-data metrics from reproducible sample metrics. Sampling
uses seed 42 and retains up to 50,000 rows within an estimated 64 MiB budget.
Comparison reports combine full-data counts and numeric aggregates with sampled
cardinality and distribution evidence. Pearson correlations align finite pairs by
row. Skewness and excess
kurtosis use sample corrections. Undefined statistics display **N/A**, and nulls
are counted separately from non-finite numbers.

EDA selection export uses the original typed values. A range can also serve as
temporary chart input. Chart configuration supports up to 12 visible XY series,
shared or separate X axes, bubble sizes, line/bar aggregations, and overlays or
paged panels. Full coverage uses every applicable row, with binned distributions
and bounded images for relationship plots. SQL Lab loads visible result rows and
columns on demand, including columns beyond the first 100.

### Project storage and replay

Projects store settings in `project.json` and keep run reports and bounded
samples under `runs/`. **References** tracks source paths, size and modification
time for replay. **Snapshots** stores complete inputs under `snapshots/`,
deduplicates by SHA-256 and verifies integrity before replay. Saved profile
samples support comparison after restart. Replay uses the recorded output paths
and quality gates. [Project storage and replay guide](docs/WORKBENCH_GUIDE.md)

### Development and verification

The shared Rust/Polars engine serves both the CLI and the Tauri 2 desktop app.
React and TypeScript handle the desktop interface. The bridge validates native
responses, and long operations run in background jobs with independent result
sessions. The desktop adapter has its own Cargo manifest.

Run the engine and native adapter checks from the repository root.

```bash
cargo fmt --all -- --check
cargo clippy --all-targets
cargo test
cargo build
node tools/check_backend_wire.mjs
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

Run the frontend checks from `apps/desktop`.

```bash
npm ci
npm run lint
npm test
npm run build
npm run test:assets
```

The wire check runs the built CLI against the frontend decoders. CI covers
Windows, macOS and Linux. The opt-in large-file benchmark is available through
`tools/benchmark_backend.py`. The recorded 1.2 GB and 5 GB measurements are
historical. [Benchmark data](docs/backend-benchmarks.json)

### Development history

Commit `2e95206` (November 7, 2026) added the shared Rust engine, command-line
workflows, desktop app, local projects, build scripts and automated checks.
The `2.0` commit adds range selection and export, plots from
selections, chart configuration and full-data relationship plots, scrollable
SQL results, startup project restoration and contract discovery.
The `2.1` release adds PostgreSQL and SQLite project sources, refreshable local
table copies and entity diagrams parsed from SQL schema files.

### Legacy Python edition

The original Python EDA script remains available separately.

```bash
pip install -r requirements.txt
python Cassandra.py path/to/data.csv
```

### Further documentation

- Module boundaries, native commands and verification. [Architecture guide](ARCHITECTURE.md)
- Statistical policy, storage, replay and source options. [Workbench guide](docs/WORKBENCH_GUIDE.md)
- Batch execution, quality gates, resource budgets and benchmarks. [Backend handoff](docs/BACKEND_GUI_HANDOFF.md)
