# React and Tauri Patterns

Use this reference for feature extraction, native integration, async ownership,
and frontend verification. [The architecture](../../../../ARCHITECTURE.md)
owns current command signatures, casing, preview bounds, session lifetime, and
native limitations. Examples below illustrate target extractions; these modules
and hooks are not already implemented in the app.

## Feature boundaries and naming

Evolve the frontend toward this shape, creating only folders used by the task:

```text
src/
  main.tsx                    # bootstrap
  app/App.tsx                 # composition, navigation, cross-feature ownership
  features/
    eda/                      # EdaPage.tsx, useDatasetPreview.ts, local styles/tests
    sql/                      # SqlPage.tsx, useQuery.ts
    quality/                  # QualityPage.tsx, contract-result presentation
    pipelines/                # PipelinePage.tsx, editor and config model
    convert/                  # ConvertPage.tsx, local form state
  shared/
    native/                   # commands, wire types, decoders, dialogs, events
    jobs/                     # shared job observation used by several workflows
    ui/                       # reusable controls and their styles
```

App composes feature entrypoints; features may import shared modules. Shared
modules must not import app/features. Do not create cross-feature internal
imports to solve shared dataset ownership: let app supply a session ID or callback.
Within a feature, keep view components, operation hooks, models, and tests together
as needed. Avoid empty architectural scaffolding and catch-all utility folders.

Use `EdaPage.tsx`, `useQuery.ts`, and domain-named utility modules such as
`previewFormat.ts`. Use `onRun` for a callback prop and `handleRun` for its local
handler. Keep existing names stable outside the change. Put related form state
near the form; derive active-job counts and chart display values during render.
Choose a reducer when transitions are complex, rather than adding another
independent boolean or a global state dependency.

## Typed native preview operation

Keep wire types in the native bridge; preserve their serialized casing. Runtime
validation is necessary at the boundary because a TypeScript generic on `invoke`
does not check the payload. This self-contained example validates the existing
preview shape without adding a schema-library dependency:

```typescript
import { invoke } from "@tauri-apps/api/core";

export type DataPreview = {
  dataset_id: string;
  row_count: number;
  column_names: string[];
  rows: string[][];
  offset: number;
  total_rows: number;
  total_columns: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

function isDataPreview(value: unknown): value is DataPreview {
  return isRecord(value) && typeof value.dataset_id === "string"
    && isCount(value.row_count) && isCount(value.offset)
    && isCount(value.total_rows) && isCount(value.total_columns)
    && isStringArray(value.column_names)
    && Array.isArray(value.rows) && value.rows.every(isStringArray);
}

export async function getPreview(datasetId: string, offset: number): Promise<DataPreview> {
  const value: unknown = await invoke("get_preview", { datasetId, offset, limit: 100 });
  if (!isDataPreview(value)) throw new Error("Invalid dataset preview response");
  return value;
}
```

Keep client validation focused on actionable boundary failures. Rust still owns
numeric/path validation and preview bounds. Preserve nullability in other DTOs;
do not convert missing/null values to fabricated measurements. Decode nested
results by their known job kind before using them as a dataset or quality report.

## A job observer with cleanup and reconciliation

The following bridge functions share the helpers from the preview example.
Keep them in native integration; do not put decoding in presentational components.
The envelope leaves `result` as `unknown` until a workflow-specific decoder
validates it. Failed validation jobs can carry a result that must remain visible.

```typescript
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

type IpcError = { code: string; message: string; recoverable: boolean };
type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type JobUpdate = {
  jobId: string; kind: string; title: string; status: JobStatus; stage: string;
  message: string | null; error: IpcError | null; result: unknown;
};

const statusRank: Record<JobStatus, number> = {
  queued: 0, running: 1, succeeded: 2, failed: 2, cancelled: 2,
};

function isJobStatus(value: unknown): value is JobStatus {
  return value === "queued" || value === "running" || value === "succeeded"
    || value === "failed" || value === "cancelled";
}

function decodeIpcError(value: unknown): IpcError | null {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.code !== "string"
    || typeof value.message !== "string" || typeof value.recoverable !== "boolean") {
    throw new Error("Invalid native error response");
  }
  return { code: value.code, message: value.message, recoverable: value.recoverable };
}

function decodeJobUpdate(value: unknown): JobUpdate {
  if (!isRecord(value) || typeof value.jobId !== "string"
    || typeof value.kind !== "string" || typeof value.title !== "string"
    || !isJobStatus(value.status) || typeof value.stage !== "string"
    || !(value.message === null || typeof value.message === "string")
    || !("result" in value)) throw new Error("Invalid native job response");
  return {
    jobId: value.jobId, kind: value.kind, title: value.title,
    status: value.status, stage: value.stage, message: value.message,
    error: decodeIpcError(value.error), result: value.result,
  };
}

export async function readJob(jobId: string): Promise<JobUpdate | null> {
  const value: unknown = await invoke("get_job", { jobId });
  return value === null ? null : decodeJobUpdate(value);
}

export function subscribeJobs(
  onUpdate: (update: JobUpdate) => void,
  onError: (error: unknown) => void,
): Promise<UnlistenFn> {
  return listen<unknown>("cassandra://job", ({ payload }) => {
    try { onUpdate(decodeJobUpdate(payload)); }
    catch (error) { onError(error); }
  });
}
```

Keep the observation hook in shared jobs when several features need it. Import
the bridge functions/types above there; the example shows their combined logic:

```typescript
import { useEffect, useState } from "react";

type JobView =
  | { phase: "idle" }
  | { phase: "loading"; jobId: string }
  | { phase: "ready"; jobId: string; update: JobUpdate }
  | { phase: "error"; jobId: string; message: string };

export function useJob(jobId: string | null, kind: string): JobView {
  const [view, setView] = useState<JobView>({ phase: "idle" });

  useEffect(() => {
    if (jobId === null) return;
    let active = true;
    let stop: UnlistenFn | undefined;

    const reportError = (error: unknown) => {
      if (!active) return;
      setView((current) => {
        if (current.phase === "ready" && current.jobId === jobId
          && statusRank[current.update.status] === 2) return current;
        return { phase: "error", jobId,
          message: error instanceof Error ? error.message : "Could not observe job" };
      });
    };

    const accept = (update: JobUpdate) => {
      if (!active || update.jobId !== jobId) return;
      if (update.kind !== kind) {
        reportError(new Error("Unexpected native job kind"));
        return;
      }
      setView((current) => {
        if (current.phase === "ready" && current.jobId === jobId) {
          const previous = statusRank[current.update.status];
          if (previous === 2 || previous > statusRank[update.status]) return current;
        }
        return { phase: "ready", jobId, update };
      });
    };

    void (async () => {
      try {
        const unlisten = await subscribeJobs(accept, reportError);
        if (!active) { unlisten(); return; }
        stop = unlisten;
        const latest = await readJob(jobId);
        if (latest === null) throw new Error("Native job was not found");
        accept(latest);
      } catch (error) { reportError(error); }
    })();

    return () => { active = false; stop?.(); };
  }, [jobId, kind]);

  if (jobId === null) return { phase: "idle" };
  return view.phase !== "idle" && view.jobId === jobId
    ? view : { phase: "loading", jobId };
}
```

Subscribe before reading the snapshot. Reconciliation handles a job that finished
before this hook subscribed. Status ranking prevents a stale queued/running
snapshot from replacing a newer update. It cannot reconstruct lost intermediate
progress, and the current protocol has no sequence number for ordering same-status
updates. Add a coordinated protocol change only if a real workflow needs that.
If moving these snippets into separate files, move the status helper with the
job model and add explicit imports rather than coupling hooks to decoder internals.

This hook observes one job; it does not start/cancel it, decode its result, release
sessions, or define app-wide ownership. In the feature operation hook, invoke the
start command, retain its ID/kind, and handle start rejection. App-level ownership
must continue tracking jobs that outlive a page so abandoned results can be closed.
Keep native cancellation pending until a terminal update; a late request can still
finish successfully under the current backend behavior.

## Result ownership, UX, and performance

- Give dataset previews and SQL previews separate owners. On page changes or a
  new request, use a request generation/identity check before accepting a response.
  Ignore a late response for a different session or offset. Closing/replacing a
  result must not invalidate a session another owner still uses.
- Release a result session when superseded, explicitly discarded, or abandoned.
  A completed open/query/pipeline can create a session even after its screen was
  left. Make an application owner responsible for those results; unsubscribing
  from an event is not backend cleanup.
- Retain strict-failure quality reports. Distinguish bad native input, engine
  failure, expected contract violations, and cancellation in the user flow.
- In the pipeline editor, preserve ordered operations and tagged configuration
  fields. Treat imported JSON as unknown, retain last valid config plus local
  editing text, and show parse errors rather than silently discarding input.
- Use semantic controls and labels. Expanded cards/dialogs need keyboard close,
  sensible focus entry/restoration, and keyboard containment if modal. Announce
  meaningful status changes without flooding assistive technologies with progress.
- Preserve the existing UI language and style conventions. Scope new feature
  styles to avoid collisions; extract shared controls for real shared behavior.
  Render dataset strings as text, not executable HTML.
- Bound table rendering through preview paging and use the supplied chart
  samples. Measure render cost before adding memoization, windowing, or another
  cache. UI formatting is local; dataset aggregation and transformation stay in
  Rust. Current React is 18: do not copy newer-only APIs without checking versions.

## Verification selection

From `apps/desktop`, `npm run build` runs TypeScript and Vite. `npm run tauri dev`
supports native smoke checks; `npm run build:tauri` packages for the current
platform when packaging is relevant. There are currently no frontend test/lint
scripts. Do not report that UI tests passed on the strength of a build.

For a behavioral change, use an existing test harness if present at task time.
If absent, perform targeted manual checks and identify the gap. Add a test
harness only when the requested work warrants it. Useful checks for these patterns:

- Preview request casing, malformed payload rejection, empty/bounded pages, and
  an old page response arriving after a new request or dataset selection.
- A job completed before subscription, a snapshot arriving after a terminal event,
  wrong-ID/kind updates, start rejection, and useful failed-job reports.
- Delayed listener registration after unmount, React StrictMode setup/cleanup,
  feature switching, and session release for abandoned/superseded results.
- Loading/empty/error/cancellation UI and keyboard/focus behavior of changed controls.
- Pipeline import/edit/save preserves the existing YAML/JSON shape and operation
  order. Native dialogs and path/capability failures require actual desktop checks.

Use mocks through the native bridge for component/async tests when a harness is
available. They cannot verify native authorization, actual engine cancellation,
or cross-platform packaging. When Rust contracts change, run the relevant separate
desktop Cargo checks described in the architecture, plus the frontend build.

## Primary references

- [React state structure](https://react.dev/learn/choosing-the-state-structure)
- [React effects](https://react.dev/learn/you-might-not-need-an-effect)
- [React custom hooks](https://react.dev/learn/reusing-logic-with-custom-hooks)
- [TypeScript narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html)
- [Tauri commands](https://v2.tauri.app/develop/calling-rust/)
- [Tauri subscriptions and channels](https://v2.tauri.app/develop/calling-frontend/)

Use the APIs available in the current manifests. These references support the
patterns; feature-folder organization and ownership rules are Cassandra decisions.
