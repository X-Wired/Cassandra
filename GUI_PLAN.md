# Cassandra GUI implementation plan

## Product direction

Cassandra will add a local desktop application for Windows, macOS, and Linux using Tauri 2, React, and TypeScript. The frontend is bundled with the native Rust backend; there is no web server, account, cloud upload, or network service in this first release. The CLI remains the automation interface and retains the legacy flags and `--run-tests` command.

## Options reviewed

| Option | Fit for Cassandra | Tradeoff |
| --- | --- | --- |
| Tauri 2 + React/TypeScript (selected) | Local file dialogs and a rich desktop UI over the existing Rust/Polars engine; broad React ecosystem for SQL editors, tables, charts, and graph editing. | Adds a web frontend toolchain and a Rust/JavaScript IPC boundary. |
| Local web app with Axum | Browser-based UI while Rust handles HTTP requests and local files. | Adds a local server lifecycle and an HTTP boundary; best if browser access or multi-client use becomes a requirement. |
| Native Rust UI with egui/eframe | Rust-only UI and native or WebAssembly rendering. | Strong fit for compact tooling; Cassandra's analytical table, chart, and visual pipeline editor benefit from a broader web UI component ecosystem. |

Tauri is a Rust plus system-WebView desktop toolkit and exposes backend commands through IPC. Its capabilities and CSP form the UI's local-system security boundary. Axum provides HTTP routing and request handling. eframe supports native and web rendering for egui. References: [Tauri architecture](https://v2.tauri.app/concept/architecture/), [Tauri security](https://tauri.app/security/), [Tauri IPC](https://v2.tauri.app/develop/calling-rust/), [Axum](https://docs.rs/axum/latest/axum/), [eframe](https://docs.rs/eframe/latest/eframe/).

## User interface

The English-language workbench is organized around Overview, EDA, SQL Lab, Data Quality, Pipelines, and Convert. It uses local file dialogs, bounded previews, export choices, clear empty states, and a shared background-job panel. The visual pipeline editor represents source files, joins, ordered transformations, and a Parquet sink; it imports and writes the existing YAML/JSON pipeline shape.

EDA presents shape, duplicate and missingness metrics, full numeric descriptive statistics and box ranges, categorical top values, histograms, a sampled missingness matrix, correlation heatmap, pairplot, and a paged data preview in analysis cards. It can also save static or interactive HTML reports and PNG charts. SQL Lab accepts SQL and local table paths, then shows a result preview and optional export. Data Quality selects a dataset plus YAML/JSON contract and displays rule/schema outcomes. Convert handles files or recursive directories, supported targets, compression, and Parquet partition columns.

## Software model and integration

Use Ports and Adapters: application use cases accept plain Rust requests and return serializable response types; CLI and Tauri are separate adapters. The GUI never invokes CLI subprocesses. Share the existing loader, EDA, SQL, quality, pipeline, sink, and conversion implementations. Use named use cases and typed DTOs instead of exposing Polars DataFrames to the frontend.

```mermaid
flowchart LR
  analyst[Analyst] --> desktop[Cassandra Desktop · Tauri + React]
  terminal[Terminal / CI] --> cli[Cassandra CLI]
  desktop -->|typed IPC commands + job events| app[Shared Rust application use cases]
  cli -->|CLI adapter| app
  app --> engines[Loader · EDA · SQL · Quality · Pipeline · Sink]
  engines --> files[(Local data files)]
```

The component boundary inside the shared Rust application is:

```mermaid
flowchart TB
  cliAdapter[CLI adapter] --> useCases[Application use cases / DTOs]
  tauriAdapter[Tauri IPC adapter / job manager] --> useCases
  useCases --> loader[Core loader + schema]
  useCases --> eda[EDA profile + reports]
  useCases --> sql[SQL engine]
  useCases --> quality[Quality contracts]
  useCases --> pipeline[Pipeline engine]
  useCases --> convert[Conversion + sinks]
```

The open/query/cancel interaction is:

```mermaid
sequenceDiagram
  actor User
  participant UI as React UI
  participant IPC as Tauri IPC / Job manager
  participant App as Shared Rust use cases
  participant Engine as Polars / Cassandra engines
  User->>UI: Select local file / run workflow
  UI->>IPC: Start typed request
  IPC-->>UI: Job ID (queued)
  IPC->>App: Run on worker thread
  App->>Engine: Load / analyze / query / transform
  UI->>IPC: Cancel (optional)
  IPC-->>App: Cooperative cancel token
  Engine-->>App: Result at safe boundary
  App-->>IPC: DTO or structured error
  IPC-->>UI: Job event + bounded preview
```

The app process owns in-memory dataset/result sessions; closing a session releases its cached DataFrame. Opening a local dataset returns a bounded preview. Each long-running use case executes on a worker and publishes job events, and cancellation is checked at safe operation boundaries. A currently active Polars call may finish before that check.

The Tauri adapter exposes narrowly scoped commands for opening/closing datasets, reading a bounded preview, running each workflow, and reading/writing pipeline configurations. Long operations run on worker threads and publish typed job events with IDs, stage, terminal state, and errors. Cancellation is cooperative at operation boundaries; an active Polars collection or other engine call may finish before cancellation takes effect. Dataset/query results remain in the local process and are read through bounded preview calls.

Restrict filesystem access to native file dialogs and validated paths passed to Rust commands. Avoid broad filesystem plugin permissions. Keep the bundled frontend local, configure CSP and window capabilities, and never expose arbitrary process execution. Use a C4 system-context view, container view, component view for the shared Rust library and adapters, and sequence diagrams for dataset open, query, pipeline execution, and cancellation. The C4 model recommends using only views that clarify the system; context and container views suffice for many teams. References: [Ports and Adapters](https://alistair.cockburn.us/hexagonal-architecture), [C4 diagrams](https://c4model.com/diagrams).

## Validation and acceptance

- Build the Rust library, CLI, Tauri backend, and React frontend; package desktop bundles on Windows, macOS, and Linux.
- Verify CLI and GUI call the same Rust use cases and that existing CLI workflows remain intact.
- Cover successful and failed IPC calls, invalid paths/configuration, typed job updates, cancellation before a task starts, and cooperative cancellation after engine calls.
- Exercise EDA report generation and previews, SQL with local files and export, successful/failed contracts, YAML pipeline import/edit/save/run, and single-file/directory conversion with Parquet partitions.
- Confirm table results stay bounded per IPC response, window interactions remain responsive during work, and no dataset is uploaded or served over a network.

## Local development

From `apps/desktop`, run `npm install` once, then `npm run tauri dev` to start the desktop application. `npm run build` type-checks and builds the React frontend; `npm run tauri build` creates release bundles for the current platform. Run the shared Rust and CLI tests from the repository root with `cargo test`.

## Current implementation caveats

Dataset profiling, SQL collection, and existing pipeline execution currently materialize Polars DataFrames in memory. Preview paging bounds IPC payloads but does not make those engine workflows out-of-core. Cancellation cannot interrupt an active Polars call. Cross-platform releases require CI runners and platform-specific packaging dependencies.
