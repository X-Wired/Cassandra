# Cassandra 4.0.0

Cassandra is a desktop app and command-line tool for working with tabular data
locally. Explore a workbook, query files with SQL, check data quality and save
a repeatable pipeline. In the desktop app, you can also compare scikit-learn
models or train a neural network and use it to predict values for new rows.

[Install](#install) · [First project](#first-project) ·
[Neural Network Lab](#neural-network-lab) · [Machine Learning](#machine-learning) ·
[Command reference](#command-reference) · [Build from source](#build-from-source)

## Install

### Windows x64

1. Open [GitHub Releases](https://github.com/X-Wired/Cassandra/releases/latest)
   and check which training tools the release includes. For both **Machine Learning**
   and **Neural Network Lab**, choose a package that includes both worker folders.
2. Download `cassandra-windows-x64.zip`. If the download is split into numbered
   parts, [reassemble the ZIP](#reassemble-a-split-windows-download) first.
3. Extract the entire archive and open `cassandra-desktop.exe`. Keep the folders
   beside the executable. The full build includes its own Python runtimes.

```text
cassandra-desktop.exe
ml-worker/
neural-worker/
  pytorch/
  tensorflow/
```

The desktop executable alone supports data exploration, SQL, validation,
pipelines and conversion. The separate `cassandra.exe` runs the
[CLI](#command-reference). If your release lacks the Lab, you can
[build the full Windows package](#windows-builds) from this checkout.

### macOS and Linux

Follow the [desktop build instructions](#macos-and-linux-builds) for your
platform. You can include the scikit-learn worker. The neural worker packaging
script currently targets Windows x64.

## First project

Select **Create project** and choose a dedicated folder. In **Overview**, use
**Add files** or **Add folder**, or drop files onto **Project data**.
Choose a dataset from the catalog to start exploring.

For a quick look at one dataset, choose **Or just open a single file** on the
welcome screen. In **Inspect and import source**, check the separator or sheet,
select **Inspect source**, review the preview and click **Open file**.

### Explore and share results

1. Open **EDA → Overview** to check missing values, duplicates and summary
   statistics. In **Explore**, use **Configure chart** to choose columns and
   **Plot data** to switch between a sample and **All · every row**.
2. Open **Convert → Reports & charts**, select **Interactive dashboard** or
   **Static summary**, choose a destination and select **Generate EDA**.
   The HTML report works offline. Choose a chart folder to save PNGs too.

Cassandra reads CSV, TSV, Excel (`.xlsx`, `.xlsm`, `.xlsb`, `.xls`), Parquet,
JSON, JSON Lines and Arrow IPC/Feather. To reuse a subset, select a range in
**Data preview**, right-click it and choose **Add as a source** or **Add as a sample**.
Both save the original typed values to Parquet. To chart the range without
saving a file, choose **Plot input → Current selection**.

### Choose a workflow

| Goal | Where to start |
| --- | --- |
| Query or join datasets | In **SQL Lab**, attach sources as tables, run SQL and export the result. |
| Find missing IDs or duplicate keys | In **Data Quality**, create or load a contract and select **Save & validate**. |
| Repeat a cleanup or export | In **Pipelines**, arrange steps, add outputs and choose which quality checks block publication. |
| Check a new delivery | In **Compare**, compare two sources or a saved profile against a source. Review schema changes, counts and distributions. |
| Compare estimators or find clusters | In [Machine Learning](#machine-learning), train several models on the same split. |
| Design a dense network and score new rows | In [Neural Network Lab](#neural-network-lab), train a classifier or regressor with PyTorch or TensorFlow. |
| Convert a file or directory tree | In **Convert**, choose CSV, Parquet or Arrow IPC and a destination. |
| Monitor work | In **Record**, inspect jobs, request cancellation and review run reports. |

### Connect data and keep runs

**Add quick source** registers a CSV, loads a `.sql` query into SQL Lab or
attaches PostgreSQL or SQLite tables to a project. Attached tables get a local
Parquet copy on first use. For an immediate copy, use **Add database** in
**Project data**. Refresh the source to read the table again. PostgreSQL
passwords stay in the session unless you select **Remember password**, which
uses the system credential store.

Loading SQL into the editor leaves execution up to you. To inspect a schema
instead, add its `.sql` file to **Project data** and choose **View diagram**.
Cassandra reads the table and key declarations without executing the script.

Projects store the catalog and settings in `project.json`. **References**
tracks the original files. **Snapshots** saves verified copies under `snapshots/`
for replay. Project training runs live in `runs/ml/` and `runs/neural-network/`.
**Export any models you want to keep before closing a standalone workspace.**
Its training history lasts only for that session.

## Neural Network Lab

Use the Lab for tabular classification or regression on one catalog source.
For example, train on past orders with `amount`, `region` and `item_count` as
predictors and `returned` as the target. Then score a file of new orders that
has the same predictors but no `returned` column.

### Train and evaluate

1. In **Data → Dataset**, choose the source, task, target and 1–128 predictors.
   Pick columns that will be available when you make predictions.
2. In **Architecture**, add or reorder dense layers. Select a layer and open
   **Network** to edit its units and activation. A network can have 1–8 hidden
   layers with 1–256 units each and ReLU, Tanh or Sigmoid activations.
3. In **Training**, choose PyTorch or TensorFlow and an optimizer (Adam or SGD).
   The defaults use Adam, 30 epochs, batches of 32 and a seed of 42. The default
   split reserves 15% each for validation and testing. Classification splits
   by class.
4. Select **Train**. **Metrics** shows training and validation curves as each
   epoch finishes. Expand **Epoch values** for the numbers. After training,
   review the results on the held-out test rows.

| Task | Target requirements | Test results |
| --- | --- | --- |
| Classification | Text, boolean or integer with 2–20 classes and at least 3 rows per class | Accuracy, macro F1 and a confusion matrix with actual classes in rows |
| Regression | Numeric with at least 3 finite values | MAE and RMSE in the original units, plus a plot of up to 500 actual and predicted pairs |

With PyTorch, **Auto** selects a CUDA device that passes a computation check
or falls back to CPU. TensorFlow uses CPU on native Windows. You can select
**Cancel** during training. If training has started, the report can retain
completed epochs, but a cancelled run has no model to export or score.

### Prepare predictors and control overfitting

- Cassandra fits preprocessing on training rows. It standardizes numeric and
  boolean predictors and fills missing or non-finite values with the training
  mean. Rows with missing targets are excluded from training and evaluation.
- Use text for categories such as `region`. Each column contributes up to 32
  one-hot indicators for frequent training values. Missing, rare and unseen
  categories produce zeros. The encoded predictors can span up to 512 columns
  before adding cluster features.
- **Data → K-means** optionally adds distances to cluster centers or one-hot
  cluster membership. The centers are fitted on training rows and reused for
  validation, testing and scoring.
- **Data → Overfitting prevention** offers dropout, L2 regularization and
  early stopping. With early stopping enabled, the worker restores the weights
  from the epoch with the lowest validation loss before evaluating the test set.

### Reuse a run or score new data

Open a successful run in **History**. Inspect its learning curves in **Metrics**
or select a layer in **Architecture** to view a sample of its weights.

| Action | Result |
| --- | --- |
| **Reuse settings** | Copies the saved configuration into an editable draft for a new training run. |
| **Export model** | Creates a new ZIP with `model.pt` (PyTorch weights) or `model.keras`, `metadata.json` and `README.txt`. The metadata includes predictor order, labels, layers and fitted preprocessing. |
| **Score** | Applies the saved model on CPU with the original engine and preprocessing. Choose a catalog source, select **Score…** and save a separate `.csv` or `.parquet` file. |

For scoring, predictor names must match. Text predictors must remain text,
and numeric or boolean predictors must remain numeric or boolean. Extra columns
are fine. Cassandra keeps all source columns and rows.

For the orders example, classification adds `predicted_returned` and
`predicted_returned_probability`. A prediction of `no` with a probability of
`0.87` means the model assigns 87% probability to **no return**. Regression
adds only the prediction. If a name is already in use, Cassandra adds a suffix
such as `_2`.

## Machine Learning

1. In **Data**, select sources and predictors. For multiple sources, choose
   **Append rows** or set key pairs, order and cardinality in **Join by keys**.
2. In **Models**, choose classification, regression or clustering. Set a target
   for supervised tasks and select one or more estimators. Under **Evaluation**,
   choose a random, temporal or group split to match how the data was collected.
3. Select **Train model** or **Train models**. Compare scores in **Performance**.
   Open **Plots** for saved diagnostics or **Export model** to save a ZIP with
   the fitted `.skops` pipeline, preprocessing, input schema and package versions.

**Diagnostics** shows a confusion matrix and per-class scores for classification,
residuals and predictions for regression, or cluster sizes and a projection for
clustering. The **Scatter plots** tab uses up to 150 shared test rows and the first six
numeric predictors. **Importance** ranks up to 20 encoded features for models
that expose weights or feature importance. Older runs only show the plots they
saved. Opening a plot does not retrain the model.

<details>
<summary>Model catalog · 8 classification, 10 regression and 5 clustering choices</summary>

| Model | Tasks | Configurable options |
| --- | --- | --- |
| Logistic Regression | Classification | Inverse regularization C |
| Gaussian Naive Bayes | Classification | Variance smoothing |
| Linear Regression | Regression | Fit intercept |
| Ridge | Regression | Regularization alpha |
| Lasso | Regression | Alpha, maximum iterations |
| Elastic Net | Regression | Alpha, L1 ratio, maximum iterations |
| Decision Tree | Classification, regression | Maximum depth, minimum samples per leaf |
| Random Forest | Classification, regression | Trees, maximum depth |
| Extra Trees | Classification, regression | Trees, maximum depth, minimum samples per leaf |
| Gradient Boosting | Classification, regression | Estimators, depth, learning rate, training fraction per stage |
| K-Nearest Neighbors | Classification, regression | Neighbors, uniform/distance weights, Euclidean/Manhattan distance |
| Support Vector Classifier / Regressor | Classification / regression | C, linear/RBF/polynomial kernel, gamma, polynomial degree, epsilon for regression |
| K-Means | Clustering | Clusters |
| Gaussian Mixture | Clustering | Components |
| Mini-Batch K-Means | Clustering | Clusters, batch size, maximum iterations |
| Bisecting K-Means | Clustering | Clusters, bisection strategy, maximum iterations |
| Mean Shift | Clustering | Bandwidth, binned seeds, maximum iterations |

Numeric predictors are standardized for linear, neighbor, SVM and clustering
models using training rows. Neighbor counts cannot exceed the training row
count. Mean Shift derives the cluster count from bandwidth. Increase the
bandwidth if it finds more than 20 clusters.

</details>

## Command reference

The CLI covers data exploration, SQL, validation, pipelines, conversion and
comparison. Both training workflows run in the desktop app.

On Windows, run `.\bin\cassandra.exe --help` from the repository root after
building. On any platform, use `cargo run --` as shown below or replace it with
the path to the compiled executable. The examples assume your own files in
`data/` and `raw/`.

```bash
# Profile a file or pick an Excel sheet
cargo run -- eda data/orders.csv --separator "," --parse-errors strict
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

SQL accepts file paths in `FROM` and `JOIN`. The output extension selects CSV,
Parquet or Arrow IPC (`.ipc` or `.arrow`). Directory conversion preserves relative
paths. Parquet supports Snappy, Zstd and uncompressed output. Use a dedicated
destination with `--partition-by` because publishing Hive-style partitions
replaces the destination directory.

You can also pass a file directly with `--run-overview`, `--run-stats`,
`--run-plots`, `--save-plots` or `--run-report`. Use `--run-tests` to run the
built-in Rust suites.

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

Chunked execution uses temporary disk space for operations such as exact
quantiles, medians and deduplication. Convert large legacy `.xls` workbooks
first. Chunked SQL rejects plans it cannot process within its execution limits.
Neural training still needs memory for the encoded data. If the worker reports
a budget error, reduce the number of rows or predictors.

Profiles distinguish full-data counts and numeric aggregates from sampled
distributions and cardinality estimates. The profile sample uses seed 42 and
keeps up to 50,000 rows within an estimated 64 MiB. See the
[workbench guide](docs/WORKBENCH_GUIDE.md) for the statistical policy and the
[backend guide](docs/BACKEND_GUI_HANDOFF.md) for execution limits.

## Build from source

Install Rust and Cargo with edition 2024 support. For the desktop app, install
Node.js with npm (CI uses Node.js 24) and the
[Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).
Windows builds need Microsoft C++ Build Tools and WebView2.

For the CLI alone, run `cargo build --locked --release --bin cassandra` from
the repository root. The default output is `target/release/cassandra`
(`cassandra.exe` on Windows).

### Windows builds

Run PowerShell in the repository root. Choose the build that matches the
features you need. Python versions below refer to **64-bit CPython** on the
build machine.

| Command | Output in `bin/` | Python required |
| --- | --- | --- |
| `.\build.ps1` | Desktop, CLI and a portable desktop ZIP with scikit-learn, PyTorch and TensorFlow | 3.14 and 3.13 |
| `.\build.ps1 -WithoutNeuralLab` | Desktop, CLI and a portable desktop ZIP with scikit-learn | 3.14 |
| `.\build.ps1 -WithoutMl` | Desktop and CLI executables only | None |

The script uses `python` for scikit-learn and `py -3.13` for the neural
engines. To create the build environments with specific interpreters, pass
`-MlPython` and `-NeuralPython`. Each neural engine has its own environment.

```powershell
.\build.ps1
.\bin\cassandra-desktop.exe
```

The ZIP contains the desktop app and selected workers. The CLI stays separate.
The packager writes a SHA-256 checksum and, for archives of 2 GiB or larger,
numbered parts and a JSON manifest. A local build also keeps the full ZIP.

### Reassemble a split Windows download

Download `cassandra-windows-x64.zip.parts.json` and every numbered part
(`.001`, `.002`, …) from the same release into one folder. Open PowerShell
there with no existing `cassandra-windows-x64.zip`. This script checks each
part, joins the parts in manifest order and verifies the complete archive.

```powershell
$package = Get-Content -LiteralPath 'cassandra-windows-x64.zip.parts.json' -Raw | ConvertFrom-Json
$archivePath = Join-Path (Get-Location) 'cassandra-windows-x64.zip'
foreach ($part in $package.parts) {
    $hash = (Get-FileHash -LiteralPath $part.name -Algorithm SHA256).Hash
    if ($hash -ne $part.sha256) { throw "Checksum mismatch in $($part.name)" }
}
$archive = [IO.File]::Open($archivePath, [IO.FileMode]::CreateNew)
try {
    foreach ($part in $package.parts) {
        $inputPart = [IO.File]::OpenRead((Join-Path (Get-Location) $part.name))
        try { $inputPart.CopyTo($archive) } finally { $inputPart.Dispose() }
    }
} finally { $archive.Dispose() }
if ((Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash -ne $package.sha256) {
    throw "Archive checksum mismatch"
}
Write-Output "Verified $archivePath"
```

Once verification succeeds, extract the ZIP and open `cassandra-desktop.exe`.

### macOS and Linux builds

From the repository root, build the desktop app for the current platform.

```bash
cd apps/desktop
npm ci
npm run build:tauri
```

Open the app bundle or install the package from the location printed at the end
of the build.

To include Machine Learning in a locally built package, run these commands from
the repository root with CPython 3.14 for the target platform.

```bash
python3.14 -m venv .venv
.venv/bin/python -m pip install --only-binary=:all: -r apps/ml-worker/requirements-build.txt
.venv/bin/python apps/ml-worker/build_worker.py
cd apps/desktop
npm ci
npm run build:tauri -- --config src-tauri/tauri.ml.conf.json
```

## Development and verification

The [architecture guide](ARCHITECTURE.md) covers the shared Rust/Polars
engine, the Tauri 2 adapter, React and TypeScript, and local Python workers.
The desktop adapter has its own Cargo manifest.

Run these checks from the repository root. The wire check uses the compiled
CLI to exercise the frontend decoders.

```bash
cargo fmt --all -- --check
cargo clippy --all-targets
cargo test
cargo build
node tools/check_backend_wire.mjs
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

From `apps/desktop`, run the frontend checks. Use `npm run tauri dev` to
launch the desktop app in development mode.

```bash
npm ci
npm run lint
npm test
npm run build
npm run test:assets
```

After a full Windows build, test both packaged neural engines from the
repository root. The integration test covers training, history, model export,
scoring and cancellation.

```powershell
$env:CASSANDRA_TEST_NEURAL_PYTORCH = (Resolve-Path .\bin\neural-worker\pytorch\python.exe).Path
$env:CASSANDRA_TEST_NEURAL_TENSORFLOW = (Resolve-Path .\bin\neural-worker\tensorflow\python.exe).Path
.\target\neural-build-pytorch\Scripts\python.exe -m unittest discover -s apps/neural-worker -v
.\target\neural-build-tensorflow\Scripts\python.exe -m unittest discover -s apps/neural-worker -v
cargo test --locked --lib packaged_neural_workers_train_export_and_cancel -- --ignored
```

For debug builds, `CASSANDRA_PYTORCH_WORKER` and `CASSANDRA_TENSORFLOW_WORKER`
can point to the packaged `python.exe` files above. Set `CASSANDRA_ML_WORKER`
to the absolute path of `ml-worker/cassandra-ml-worker.exe` for scikit-learn.
`CASSANDRA_NEURAL_THREADS` sets the neural worker CPU thread count up to 16.

See the [CI workflow](.github/workflows/verify.yml) for the platform checks.
The optional [large-file benchmark](tools/benchmark_backend.py) has
[historical results](docs/backend-benchmarks.json) for 1.2 GB and 5 GB inputs.

### Legacy Python edition

The original Python EDA script remains available separately.

```bash
pip install -r requirements.txt
python Cassandra.py path/to/data.csv
```
