---
name: cassandra-backend
description: "Implement or review Cassandra Rust/Polars workflows, shared application use cases, CLI behavior, Tauri Rust commands, and background jobs. Use for backend changes in this repository; React/TypeScript UI and IPC consumption belong to cassandra-frontend."
---

# Cassandra Backend

## Orient the change

Read the repository's [architecture](../../../ARCHITECTURE.md), then inspect
the relevant implementation, manifests, and callers. Distinguish current behavior
from target boundaries; preserve observable contracts when they differ. Resolve
this repository-relative link from the skill directory, not the shell's working
directory. This skill applies to Cassandra, not an unrelated Rust project.

Read [Rust and native adapter patterns](references/rust-patterns.md) when changing
use cases, native jobs, IPC contracts, or selecting verification. It includes an
illustrative new use case wired to both CLI and Tauri.

## Place behavior at the right boundary

- Keep reusable workflow behavior in the shared Rust library. CLI owns argument
  parsing, terminal presentation, and exit status; Tauri owns command/event
  translation and desktop jobs. The library must not depend on Tauri or React.
- Reuse core loaders, EDA calculations, engine operations, and `SinkEngine`.
  Polars types may remain inside Rust; return serializable DTOs across IPC.
- Split DTOs, session storage, profiling, and individual use cases only where the
  requested change benefits from a cohesive boundary. Preserve existing public
  imports with re-exports when needed. Introduce traits for actual substitution
  or test seams, not as a mandatory layer around every operation.
- Separate computation from printing and file effects as touched code evolves.
  Keep the change incremental; architectural debt does not require a whole-app
  migration before a local fix.

## Write maintainable Rust

- Use domain names consistently: dataset, preview, contract, rule, pipeline,
  source, sink, query, and job. Use `snake_case` for modules/functions/variables,
  `UpperCamelCase` for types/variants/traits, and `SCREAMING_SNAKE_CASE` for constants.
- Keep responsibilities and visibility narrow. Prefer borrowing when ownership
  is unnecessary; inspect the real cost of clones and materialization.
- Preserve typed `CassandraError` where used and contextual `anyhow` errors in
  application orchestration. Map errors to `IpcError` at the native boundary.
  Do not introduce panics or process exits for recoverable library errors, or
  classify errors by parsing human-readable messages.
- Preserve CLI flags, exit semantics, configuration tags, defaults, relative-path
  behavior, and serialized field names. Coordinate contract changes with all
  consumers and update the architecture when a boundary changes.

## Bound native work and resource lifetime

- Keep expensive Polars work and file operations off the UI thread. Reuse the
  job manager for long workflows; a function being `async` alone does not make
  blocking work safe. Inspect lock duration and do not hold session/job locks
  over expensive computation or event emission.
- Retain lazy plans where the operation supports them. Identify every `collect`,
  eager load, and full-column pass affected by the change. Preview paging limits
  IPC size; it does not establish streaming or out-of-core execution.
- Preserve preview bounds, job IDs, terminal outcomes, and useful failed-job
  reports. Check cancellation at supported safe boundaries and describe its
  actual coverage. Do not promise interruption of an active engine call or
  rollback of completed writes.
- Release unused dataset/result sessions, including abandoned results. Consider
  retained job payloads and concurrent worker memory when changing their lifetime.
- Validate native inputs and file operations in Rust. Dialog selection and plugin
  capabilities are not authorization for custom commands; assess path access and
  overwrite behavior for the requested operation without widening permissions.

## Verify and hand off

Select checks from the reference for the changed surface. Test behavior and
compatibility, including the relevant error, resource, or cancellation paths.
Root Cargo checks do not cover the separate desktop manifest. Report checks
actually run, pre-existing failures, and any unverified native behavior. For
documentation-only changes, validate the skill and its links instead of building
the application. Do not add dependencies or unrelated tooling merely to satisfy
a generic checklist.
