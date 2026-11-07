import { useState, type ComponentProps } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SqlPage } from "./SqlPage";
import { makeEdaProfile } from "../../test/edaProfile";
import { makeJob, makeProject, makeRun } from "../../test/fixtures";
import type { QueryHistoryEntry } from "../../shared/native/types";

function setup(
  initialSql = "SELECT * FROM data;",
  overrides: Partial<ComponentProps<typeof SqlPage>> = {},
) {
  const project = makeProject();
  const profile = makeEdaProfile();
  const sources = [
    ...project.catalog,
    {
      ...project.catalog[0],
      id: "source-2",
      alias: "customers",
      path: "D:/customers.csv",
    },
  ];
  const onRun = vi.fn(),
    onCancel = vi.fn(),
    onClear = vi.fn(),
    onClearOutput = vi.fn(),
    onPage = vi.fn();
  const run = makeRun();
  run.workflow = "query";
  run.error = {
    code: "publication",
    message: "Export destination unavailable",
  };
  run.warnings = ["Retained query warning"];
  run.outputs = ["D:/retained-query.parquet"];
  function Harness() {
    const [sql, setSql] = useState(initialSql),
      [attached, onAttached] = useState(["source-1"]);
    return (
      <>
        <SqlPage
          sql={sql}
          history={[]}
          onLoadHistory={vi.fn()}
          onClearHistory={vi.fn()}
          setSql={setSql}
          output="D:/query.csv"
          onChooseOutput={vi.fn()}
          onClearOutput={onClearOutput}
          onChoose={vi.fn()}
          onRun={() => onRun(sql)}
          onClear={onClear}
          busy={false}
          preview={profile.preview}
          previewBusy={false}
          onPage={onPage}
          sources={sources}
          attached={attached}
          onAttached={onAttached}
          schemas={{
            "D:/data.csv": profile.exact_columns.map((column) => [
              column.name,
              column.data_type,
            ]),
          }}
          sourceStates={{}}
          onInspect={vi.fn()}
          onRefresh={vi.fn()}
          onLocate={vi.fn()}
          onRemove={vi.fn()}
          settings={<span>Execution settings content</span>}
          plan={run.plan}
          latestRun={run}
          jobs={[makeJob("query-job", "running")]}
          onCancel={onCancel}
          {...overrides}
        />
        <output aria-label="Complete SQL">{sql}</output>
      </>
    );
  }
  render(<Harness />);
  return { onRun, onCancel, onClear, onClearOutput, onPage };
}

it("attaches multiple tables and inserts a qualified column at the editor selection", () => {
  const { onRun } = setup();
  const editor = screen.getByRole("textbox", {
    name: "SQL query",
  }) as HTMLTextAreaElement;
  editor.setSelectionRange(7, 8);
  fireEvent.click(screen.getByRole("button", { name: "Insert data.revenue" }));
  expect(editor.value).toBe('SELECT "data"."revenue" FROM data;');
  expect(document.activeElement).toBe(editor);
  fireEvent.change(screen.getByLabelText("Catalog table"), {
    target: { value: "source-2" },
  });
  fireEvent.click(screen.getByLabelText("Attach customers"));
  expect(screen.getByText("2 TABLES")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Catalog table"), {
    target: { value: "source-1" },
  });
  expect(
    (screen.getByLabelText("Attach data") as HTMLInputElement).checked,
  ).toBe(true);
  fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
  expect(onRun).toHaveBeenCalledWith('SELECT "data"."revenue" FROM data;');
});

it("preserves undisplayed query text when editing another page and runs the full statement", () => {
  const source = Array.from(
    { length: 40 },
    (_, index) => `SELECT ${index} AS value_${index};`,
  ).join("\n");
  const { onRun } = setup(source);
  const editor = screen.getByRole("textbox", {
    name: "SQL query",
  }) as HTMLTextAreaElement;
  const firstPage = editor.value;
  expect(firstPage.length).toBeLessThan(source.length);
  fireEvent.click(screen.getByRole("button", { name: "Next query text" }));
  const secondPage = editor.value;
  const changed = secondPage.replace("SELECT", "SELECT DISTINCT");
  fireEvent.change(editor, { target: { value: changed } });
  const expected =
    source.slice(0, firstPage.length) +
    changed +
    source.slice(firstPage.length + secondPage.length);
  expect(screen.getByLabelText("Complete SQL").textContent).toBe(expected);
  fireEvent.click(screen.getByRole("button", { name: "Run query" }));
  expect(onRun).toHaveBeenCalledWith(expected);
});

it("keeps a large pasted query intact and preserves the following undisplayed text", () => {
  const source = Array.from(
    { length: 25 },
    (_, index) => `SELECT ${index};`,
  ).join("\n");
  setup(source);
  const editor = screen.getByRole("textbox", {
    name: "SQL query",
  }) as HTMLTextAreaElement;
  const previousPage = editor.value;
  const pasted = "SELECT '😀' AS name;\n".repeat(70);
  fireEvent.change(editor, { target: { value: pasted } });
  expect(screen.getByLabelText("Complete SQL").textContent).toBe(
    pasted + source.slice(previousPage.length),
  );
  expect(
    (
      screen.getByRole("button", {
        name: "Previous query text",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});

it("selects, copies, replaces, and restores the entire query across editor pages", () => {
  const source = Array.from(
    { length: 30 },
    (_, index) => `SELECT ${index};`,
  ).join("\n");
  setup(source);
  const editor = screen.getByRole("textbox", {
    name: "SQL query",
  }) as HTMLTextAreaElement;
  fireEvent.keyDown(editor, { key: "a", ctrlKey: true });
  const setData = vi.fn();
  fireEvent.copy(editor, { clipboardData: { setData } });
  expect(setData).toHaveBeenCalledWith("text/plain", source);
  fireEvent.change(editor, { target: { value: "SELECT 42;" } });
  expect(screen.getByLabelText("Complete SQL").textContent).toBe("SELECT 42;");
  fireEvent.keyDown(editor, { key: "z", ctrlKey: true });
  expect(screen.getByLabelText("Complete SQL").textContent).toBe(source);
  fireEvent.keyDown(editor, { key: "z", ctrlKey: true, shiftKey: true });
  expect(screen.getByLabelText("Complete SQL").textContent).toBe("SELECT 42;");
});

it("retains export controls, cancellation, settings, and failed-run warnings beside the results", () => {
  const { onCancel, onClear, onClearOutput } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Clear export path" }));
  expect(onClearOutput).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Clear query results" }));
  expect(onClear).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel active job" }));
  expect(onCancel).toHaveBeenCalledWith("query-job");
  const workspace = screen.getByRole("region", { name: "SQL workspace" });
  fireEvent.change(screen.getByLabelText("Workspace view"), {
    target: { value: "Settings" },
  });
  expect(
    within(workspace).getByText("Execution settings content"),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Workspace view"), {
    target: { value: "Last run" },
  });
  expect(within(workspace).getByRole("alert").textContent).toBe(
    "Export destination unavailable",
  );
  fireEvent.click(screen.getByRole("button", { name: "Next run notes" }));
  expect(within(workspace).getByText("Retained query warning")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next run notes" }));
  expect(within(workspace).getByText("D:/retained-query.parquet")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Query results" })).toBeTruthy();
});

it("searches and pages the query history, loading complete SQL without executing it", () => {
  const history: QueryHistoryEntry[] = Array.from(
    { length: 7 },
    (_, index) => ({
      id: `query-${index}`,
      query: `SELECT ${index};\n${"-- complete statement\n".repeat(40)}`,
      tables: ["data"],
      executed_at: "2026-11-05T01:00:00Z",
      status: index === 6 ? "failed" : "succeeded",
      job_id: null,
      duration_ms: 20,
      error: index === 6 ? "Missing table" : null,
    }),
  );
  const onLoadHistory = vi.fn(),
    onClearHistory = vi.fn();
  const { onRun } = setup("SELECT 1", {
    history,
    onLoadHistory,
    onClearHistory,
  });
  fireEvent.click(screen.getByRole("button", { name: "History (7)" }));
  const panel = screen.getByRole("region", { name: "Query history" });
  expect(
    within(panel).getAllByRole("button", { name: "Load query" }),
  ).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Next query history" }));
  expect(within(panel).getByText("Missing table")).toBeTruthy();
  fireEvent.change(within(panel).getByRole("searchbox"), {
    target: { value: "SELECT 6" },
  });
  fireEvent.click(within(panel).getByRole("button", { name: "Load query" }));
  expect(onLoadHistory).toHaveBeenCalledWith(history[6]);
  expect(onRun).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "SQL query" }),
  );
  fireEvent.click(
    within(panel).getByRole("button", { name: "Clear query history" }),
  );
  expect(onClearHistory).toHaveBeenCalledOnce();
});
