import {
  isQueryHistoryEntry,
  isWorkflowResponse,
} from "../../shared/native/decode";
import type { JobUpdate, QueryHistoryEntry } from "../../shared/native/types";

export const QUERY_HISTORY_LIMIT = 100;
const standaloneKey = "cassandra.sql-history.v1";

export function finishQueryHistory(
  history: QueryHistoryEntry[],
  jobs: JobUpdate[],
) {
  let changed = false;
  const next = history.map((entry) => {
    const job =
      entry.status === "running" &&
      jobs.find(
        (job) =>
          job.jobId === entry.job_id &&
          job.status !== "queued" &&
          job.status !== "running",
      );
    if (!job) return entry;
    changed = true;
    const response = isWorkflowResponse(job.result) ? job.result : null;
    return {
      ...entry,
      status:
        job.status === "succeeded"
          ? ("succeeded" as const)
          : job.status === "cancelled"
            ? ("cancelled" as const)
            : ("failed" as const),
      duration_ms: response?.run.duration_ms ?? null,
      error:
        job.error?.message ??
        response?.run.error?.message ??
        (job.status === "failed" ? (job.message ?? "Query failed.") : null),
    };
  });
  return changed ? next : history;
}

export function restoreQueryHistory(history: QueryHistoryEntry[]) {
  return history.slice(0, QUERY_HISTORY_LIMIT).map((entry) =>
    entry.status === "running"
      ? {
          ...entry,
          status: "interrupted" as const,
          error: "The workspace closed before the query outcome was received.",
        }
      : entry,
  );
}

export function readStandaloneHistory(): QueryHistoryEntry[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(standaloneKey) ?? "[]",
    );
    return Array.isArray(value)
      ? restoreQueryHistory(value.filter(isQueryHistoryEntry))
      : [];
  } catch {
    return [];
  }
}

export function writeStandaloneHistory(history: QueryHistoryEntry[]) {
  localStorage.setItem(
    standaloneKey,
    JSON.stringify(history.slice(0, QUERY_HISTORY_LIMIT)),
  );
}
