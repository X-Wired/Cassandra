import { beforeEach, expect, it } from "vitest";
import type { QueryHistoryEntry } from "../../shared/native/types";
import { isProject, isQueryHistoryEntry } from "../../shared/native/decode";
import { makeProject } from "../../test/fixtures";
import {
  readStandaloneHistory,
  restoreQueryHistory,
  writeStandaloneHistory,
} from "./queryHistory";

export const historyEntry = (index = 1): QueryHistoryEntry => ({
  id: `query-${index}`,
  query: `SELECT ${index}`,
  tables: ["data"],
  executed_at: "2026-11-05T01:00:00Z",
  status: "succeeded",
  job_id: `job-${index}`,
  duration_ms: 20,
  error: null,
});
beforeEach(() => localStorage.clear());

it("retains the last 100 full statements and marks unfinished attempts as interrupted on reopening", () => {
  const history = Array.from({ length: 103 }, (_, index) =>
    historyEntry(index),
  );
  history[0] = {
    ...history[0],
    status: "running",
    query: "SELECT 1;\n".repeat(100),
  };
  writeStandaloneHistory(history);
  const loaded = readStandaloneHistory();
  expect(loaded).toHaveLength(100);
  expect(loaded[0].query).toBe(history[0].query);
  expect(loaded[0].status).toBe("interrupted");
  expect(restoreQueryHistory(history)[0].status).toBe("interrupted");
  expect(history[0].status).toBe("running");
});

it("accepts older project manifests and rejects malformed history entries at the native boundary", () => {
  const project = makeProject();
  expect(isProject(project)).toBe(true);
  expect(
    isProject({
      ...project,
      workspace: { ...project.workspace, query_history: [historyEntry()] },
    }),
  ).toBe(true);
  expect(
    isQueryHistoryEntry({ ...historyEntry(), executed_at: "invalid" }),
  ).toBe(false);
  expect(isQueryHistoryEntry({ ...historyEntry(), status: "unknown" })).toBe(
    false,
  );
  localStorage.setItem("cassandra.sql-history.v1", "invalid JSON");
  expect(readStandaloneHistory()).toEqual([]);
});
