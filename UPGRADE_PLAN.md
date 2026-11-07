# 🏛️ Cassandra Architecture & Upgrade Plan: Dual-Pillar Engine (EDA + Data Engineering)

> **Vision:** Elevate **Cassandra** into a unified, high-performance, pure-Rust data platform.  
> The system is architected as two cooperative pillars sharing a single Arrow/Polars core:  
> 1. **Cassandra EDA** (Exploratory Data Analysis, Profiling, Statistical Insights, Visual Reports)  
> 2. **Cassandra DE** (Data Engineering, SQL Engine, Data Quality & Contracts, ETL Pipelines, Lake Exports)

---

## 1. Core Architecture Principles

1. **Zero Regression for EDA:** Existing workflows (`--run-overview`, `--run-stats`, `--run-plots`, `--run-report`, `--chunksize`) remain 100% functional and backward-compatible.
2. **Pure Rust:** Zero Python, JVM, or external runtime dependencies. Compiles to a single, portable, blazingly fast native binary.
3. **Shared Core Engine:** Both pillars run on a shared Polars `LazyFrame` streaming backbone, unlocking out-of-core execution for datasets exceeding physical RAM.
4. **Ergonomic CLI:** Clean subcommand structure (`eda`, `query`, `validate`, `pipeline`, `convert`) with graceful fallback to legacy EDA behavior when invoked without subcommands.

---

## 2. High-Level System Architecture

```mermaid
graph TD
    subgraph Storage ["Universal Data Sources"]
        CSV[CSV / TSV / GZ]
        Parquet[Parquet (Snappy/Zstd)]
        IPC[Arrow IPC / Feather]
        Excel[Excel Sheets]
        NDJSON[JSON / NDJSON]
    end

    subgraph Core ["Shared Engine Core (src/core)"]
        Loader["Unified Lazy Loader & Format Detector"]
        Catalog["Schema Inference & Type System"]
        Exec["Polars LazyFrame & Streaming Optimizer"]
        Storage --> Loader
        Loader --> Catalog
        Catalog --> Exec
    end

    subgraph EDA ["Pillar 1: Cassandra EDA (src/eda)"]
        Exec --> Profiler["Column Profiling & Overview"]
        Exec --> Stats["Descriptive Stats, Skew, Kurtosis"]
        Exec --> Plots["Visualizations (Plotters PNG)"]
      Exec --> Report["Automated Reports (HTML + Interactive SVG)"]
    end

    subgraph DE ["Pillar 2: Cassandra DE (src/engine)"]
        Exec --> SQL["In-Memory ANSI SQL (SQLContext)"]
        Exec --> Quality["Data Quality & Contracts Engine"]
        Exec --> Pipeline["Declarative ETL Pipeline (YAML)"]
        Exec --> Sink["Partitioned Lake Sink (Hive Parquet)"]
    end

    subgraph Deliverables ["Outputs"]
      Report --> HTMLOut["report.html (Interactive / Static)"]
        Plots --> PNGOut["plots/*.png"]
        Quality --> ValidationReport["Contract Test JSON / Exit Code"]
        Sink --> LakeOut["data_lake/year=2026/month=10/*.parquet"]
        SQL --> QueryOut["Terminal Table / CSV / Parquet"]
    end
```

---

## 3. Pillar Breakdown

### Pillar 1: Cassandra EDA (Exploratory Data Analysis)
*Preserving and elevating the existing analytical toolset.*

* **Deep Profiling & Overview:**
  * Shape, memory usage, sparsity, cardinality, and type breakdown.
  * Missingness matrix & null-pattern clustering.
* **Comprehensive Statistical Suite:**
  * Central tendency (mean, median, trimmed mean), dispersion (std, IQR, MAD).
  * Distribution shape (skewness, kurtosis, percentiles 1%–99%).
  * Correlation matrix (Pearson, Spearman) with automated multicollinearity warnings.
  * Frequency distributions and top-k categorization for high-cardinality text columns.
* **Visual Diagnostics:**
  * Static headless PNG rendering via `plotters` (correlation heatmaps, distributions, boxplots, pairplots).
  * **Upgrade:** Dynamic, self-contained HTML reports with responsive SVG charts, client-side filtering, and interactive tooltips.

---

### Pillar 2: Cassandra DE (Data Engineering & Lakehouse Engine)
*Industrial-grade transformation, validation, and analytics.*

* **In-Memory ANSI SQL (`cassandra query`):**
  * Execute queries directly against local files:
    ```bash
    cassandra query "SELECT department, COUNT(*), AVG(salary) FROM 'employees.parquet' GROUP BY department"
    ```
  * Export query results directly to Parquet, CSV, or formatted terminal tables.
* **Data Quality & Contract Validator (`cassandra validate`):**
  * Declarative assertions (similar to *Great Expectations* / *Soda Core* in Rust):
    * `is_not_null`, `is_unique`, `between(min, max)`, `matches_regex(pattern)`, `allowed_values([...])`.
  * Automated schema drift detection: alerts if upstream data changes column types or drops keys.
  * Deterministic exit codes (`0` = pass, `1` = contract failure) for CI/CD data pipelines.
* **Declarative ETL Pipelines (`cassandra pipeline`):**
  * YAML-defined pipeline execution:
    * **Extract:** Load and join multiple heterogeneous sources (e.g., CSV + Parquet).
    * **Transform:** Filter, cast, compute derived expressions, Winsorize outliers, handle null imputations.
    * **Load:** Write partitioned outputs with compression.
* **High-Speed Transcoding & Lake Partitioning (`cassandra convert`):**
  * Zero-cost format migration: `CSV -> Snappy Parquet` or `Excel -> Arrow IPC`.
  * Hive-style directory partitioning (e.g., `--partition-by year,region`).

---

## 4. Proposed Source Code Directory Structure

Refactor `src/` to strictly decouple the shared engine, the EDA module, and the DE module:

```
src/
├── main.rs                     # CLI entry point, subcommand parser, legacy router
├── core/                       # Shared Engine Foundation
│   ├── mod.rs
│   ├── loader.rs               # Multi-format lazy reader & auto-detector
│   ├── formats.rs              # Parquet, Arrow IPC, CSV, Excel, NDJSON adapters
│   ├── schema.rs               # Schema introspection & drift tracker
│   └── error.rs                # Cassandra unified error definitions
├── eda/                        # Pillar 1: Exploratory Data Analysis
│   ├── mod.rs
│   ├── overview.rs             # Dataset overview & missingness inspection
│   ├── stats.rs                # Descriptive statistics, moments, correlations
│   ├── plots.rs                # Plotters static visualizer (boxplots, heatmaps)
│   ├── interactive.rs          # Interactive HTML + ECharts generator
│   └── report.rs               # Comprehensive automated report builder
├── engine/                     # Pillar 2: Data Engineering
│   ├── mod.rs
│   ├── sql.rs                  # Polars SQLContext query runner
│   ├── quality.rs              # Data contracts, rules parser, verification engine
│   ├── pipeline.rs             # Declarative ETL executor (YAML pipeline runner)
│   └── sink.rs                 # Parquet writer & Hive partition exporter
└── tests/                      # Unified integration and test suite
    ├── mod.rs
    ├── eda_tests.rs
    └── de_tests.rs
```

---

## 5. CLI Design & Command Matrix

### Backward-Compatible Mode (Legacy EDA)
Existing CLI syntax remains completely intact:
```bash
# Direct EDA run
cassandra data.csv --run-overview --run-stats --run-plots --save-plots plots/
cassandra data.csv --run-report eda_report.html
```

### Modern Subcommand Interface
```bash
# 1. Dedicated EDA Command
cassandra eda data.parquet --interactive-report report.html

# 2. In-Memory SQL Querying
cassandra query "SELECT status, SUM(amount) FROM 'orders.parquet' GROUP BY status" --output results.csv

# 3. Data Quality & Contract Testing
cassandra validate data.parquet --rules contracts/orders_contract.yaml --strict

# 4. ETL Pipeline Execution
cassandra pipeline pipelines/daily_aggregation.yaml

# 5. Format Transcoding & Partitioning
cassandra convert raw_logs.csv processed_lake/ --to parquet --compression zstd --partition-by date,service
```

---

## 6. Phased Implementation Roadmap

```mermaid
gantt
    title Cassandra Dual-Pillar Implementation Roadmap
    dateFormat  YYYY-MM-DD
    section Phase 1: Foundation
    Modularize Core & Preserve Legacy EDA   :p1_1, 2026-10-15, 2d
    Add Parquet, IPC, & Lazy Streaming     :p1_2, after p1_1, 2d
    section Phase 2: In-Memory SQL
    Implement Polars SQLContext CLI         :p2_1, after p1_2, 2d
    section Phase 3: Data Quality
    Build Assertions & Contract Engine      :p3_1, after p2_1, 3d
    Schema Drift & CI/CD Exit Codes         :p3_2, after p3_1, 1d
    section Phase 4: ETL & Lake Sinks
    Declarative Pipeline Runner (YAML)      :p4_1, after p3_2, 3d
    Hive-style Partitioned Parquet Writer   :p4_2, after p4_1, 2d
    section Phase 5: EDA Elevation
    Embed Interactive SVG Charts in Reports  :p5_1, after p4_2, 2d
    Documentation & Benchmark Suite         :p5_2, after p5_1, 1d
```

### Phase 1: Shared Core Foundation & Format Modernization
- [x] Add `parquet`, `ipc`, `streaming`, and `sql` features to `polars` in `Cargo.toml`.
- [x] Reorganize modules into `core/`, `eda/`, and `engine/` without changing CLI outputs or behavior.
- [x] Implement lazy file scanners (`scan_csv`, `scan_parquet`, `scan_ipc`) for memory-efficient out-of-core handling.

### Phase 2: In-Memory SQL Analytics (`cassandra query`)
- [x] Wrap `polars::sql::SQLContext` in `src/engine/sql.rs`.
- [x] Register loaded files as transient SQL tables.
- [x] Support output formatting: interactive CLI table (`comfy-table`), CSV, or Parquet.

### Phase 3: Data Quality & Contracts Engine (`cassandra validate`)
- [x] Define contract schema format (YAML/JSON) with rule types:
  - `not_null`, `unique`, `min_value`, `max_value`, `regex`, `allowed_set`.
- [x] Evaluate rules with typed Polars columns and generate structured JSON pass/fail reports.
- [x] Enforce CI/CD exit codes when `--strict` is set; include schema drift in contract results.

### Phase 4: ETL Pipelines & Partitioned Lake Exports (`cassandra pipeline` & `convert`)
- [x] Implement declarative YAML pipeline parser (`Extract -> Transform -> Sink`).
- [x] Implement multi-column Hive-style directory partitioner with configurable Parquet compression.
- [x] Implement recursive `cassandra convert` batch format migration.

### Phase 5: EDA Modernization (Interactive Visual Profiler)
- [x] Preserve existing `plotters` PNG charts for headless/terminal environments.
- [x] Create a self-contained interactive HTML report with responsive SVG charts, hover details, and column filtering.
- [x] Update `README.md` and document dual-pillar workflows.
