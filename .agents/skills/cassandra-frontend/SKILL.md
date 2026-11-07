---
name: cassandra-frontend
description: "Implement or review Cassandra desktop React/TypeScript features, styles, accessibility, state, and typed Tauri IPC consumption. Use for frontend work in this repository; Rust application logic, native commands, and job execution belong to cassandra-backend."
---

# Cassandra Frontend

## Orient the change

Read the repository's [architecture](../../../ARCHITECTURE.md), then inspect
the affected screen, native command, DTOs, package scripts, and TypeScript config.
Resolve this repository-relative link from the skill directory. The architecture
owns current wire contracts and the distinction between existing and target
structure. This skill applies to Cassandra, not an unrelated React project.

Read [React and Tauri patterns](references/react-tauri-patterns.md) when extracting
features, changing native synchronization, or selecting checks. It includes a
typed preview call and a race-aware job hook example. For Rust changes, also use
the project's backend skill; frontend guidance does not redefine native behavior.

## Evolve by feature

- Use `app` for bootstrap and composition, `features` for workflow UI and hooks,
  and `shared` for reusable UI and native integration. App composes features;
  features consume shared modules; shared must not import app or features.
- Keep components, state, tests, and hooks near their feature. Coordinate
  cross-feature actions in app rather than importing another feature's internals.
  Promote code to shared only when it has a real common purpose.
- Extract cohesive responsibilities from the current entry file as the task
  requires. Keep changes incremental and preserve the existing user workflow.
  Do not impose a new state library, router, UI framework, or generated-type
  toolchain without a concrete need in the requested change.

## Keep React and TypeScript explicit

- Keep state near its owner, derive values during render, and group values that
  must change together. Model mutually exclusive async states with discriminated
  unions rather than independent contradictory booleans.
- Use effects for external synchronization, including native subscriptions, with
  correct dependencies and cleanup. Put user-triggered work in event handlers.
  Extract purpose-specific hooks; avoid generic lifecycle wrappers.
- Retain strict TypeScript. Use `unknown` at untrusted boundaries, validate and
  narrow it, and avoid `any`, double assertions, and broad records as substitutes
  for known DTOs. `invoke<T>` and `listen<T>` do not validate runtime payloads.
- Use `PascalCase` for components/types and component filenames, `camelCase` for
  functions/variables, `useSomething` for hooks and their files, `onAction` for
  callback props, and `handleAction` for local handlers. Prefer descriptive
  `is`/`has`/`can` booleans and domain names over generic helpers.

## Isolate IPC and async ownership

- Put native calls, wire DTOs, decoding, dialogs, and event subscription adapters
  behind typed functions in shared native integration. Presentational components
  should consume props or feature hooks rather than raw command strings.
- Preserve current command argument casing and nested Serde field names. Update
  Rust producers and TypeScript consumers together when contracts change.
- Correlate jobs by ID and kind; reconcile fast completions with `get_job`.
  Keep failed validation reports visible. Clean up subscriptions even when their
  asynchronous registration resolves after unmount.
- Give each preview/result an explicit owner. Ignore obsolete page responses and
  superseded job results; release abandoned sessions through the native owner.
  Unmounting a listener does not by itself cancel a job or close a dataset.
- Show loading, empty, error, success, and cancellation states appropriate to the
  workflow. A cancellation request is pending until the backend's terminal update.

## Preserve desktop usability and bounded rendering

- Keep interface text in English and follow the existing visual language. Reuse
  components/styles for shared behavior, keeping feature styles scoped where
  practical. Use semantic controls, labels, accessible names, visible focus,
  keyboard operation, and focus restoration for dialogs or expanded cards.
- Consume bounded previews and sampled charts. Keep dataset computation in Rust;
  formatting and display-only geometry may stay in React. Measure render issues
  before adding memoization or virtualization.
- Preserve native dialog and CSP boundaries. Handle rejected native calls;
  frontend validation improves UX but cannot replace Rust validation or access
  control. Avoid interpolating data into executable HTML.

## Verify and hand off

Use the build and behavior checks in the reference. Distinguish installed tools
from proposed ones: there are currently no frontend lint/unit-test scripts.
Report checks actually run and native interactions that still need verification.
Update the architecture when module boundaries or IPC contracts change.
