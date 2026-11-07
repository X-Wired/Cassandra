import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ProjectPage, type ProjectPageProps } from "./ProjectPage";
import { makeProject, makeRun } from "../../test/fixtures";
import { defaultPipeline } from "../../shared/native/types";
import { native } from "../../shared/native/commands";

vi.mock("../../shared/native/commands", () => ({
  native: { subscribeFileDrop: vi.fn() },
}));
beforeEach(() =>
  vi.mocked(native.subscribeFileDrop).mockResolvedValue(vi.fn()),
);
function setup() {
  const project = makeProject();
  project.queries = Array.from({ length: 30 }, (_, index) => ({
    name: `Query ${index}`,
    query: `SELECT ${index}`,
    tables: ["data"],
  }));
  const pipeline = defaultPipeline();
  pipeline.name = "Saved pipeline";
  project.pipelines = [pipeline];
  project.contracts = [{ schema: {}, rules: [] }];
  const run = makeRun();
  run.warnings = ["First warning", "Second warning"];
  project.history = [{ run, profile: null, sample_file: null, sources: [] }];
  const props: ProjectPageProps = {
    project,
    path: "D:/project",
    preferences: { storage_mode: "references" },
    onPreferences: vi.fn(),
    onProject: vi.fn(),
    busy: false,
    sources: <span>Catalog content</span>,
    sourceCount: 1,
    workspaceActions: <button>Open project</button>,
    onAddFiles: vi.fn(),
    onAddFolder: vi.fn(),
    onDropSources: vi.fn(),
    onError: vi.fn(),
    executionSettings: <span>Execution controls</span>,
    edaSettings: {
      report_format: "static",
      report_directory: "D:/reports",
      plots_directory: "D:/charts",
    },
    onEdaSettings: vi.fn(),
    onChooseOutput: vi.fn(),
    onConfigure: vi.fn(),
    onSave: vi.fn(),
    onDeleteRun: vi.fn(),
    onReplayRun: vi.fn(),
    onLoadQuery: vi.fn(),
    onLoadPipeline: vi.fn(),
    onLoadContract: vi.fn(),
    currentQuery: "SELECT 42",
    currentTables: ["data"],
    currentPipeline: pipeline,
    currentContract: { schema: {}, rules: [] },
  };
  function Harness() {
    const [value, setValue] = useState(project);
    return (
      <ProjectPage
        {...props}
        project={value}
        onProject={(next) => {
          props.onProject(next);
          setValue(next);
        }}
      />
    );
  }
  render(<Harness />);
  return props;
}

it("keeps project, data and analysis settings available on one page and preserves their actions", () => {
  const props = setup();
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.getByLabelText("Project name")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Project datasets" })).toBeTruthy();
  expect(
    screen.getByRole("region", { name: "Analysis configuration" }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Project name"), {
    target: { value: "Renamed" },
  });
  fireEvent.change(screen.getByLabelText("Save project runs"), {
    target: { value: "snapshots" },
  });
  expect(props.onProject).toHaveBeenLastCalledWith(
    expect.objectContaining({ name: "Renamed", storage_mode: "snapshots" }),
  );
  fireEvent.change(screen.getByLabelText("Global storage default"), {
    target: { value: "snapshots" },
  });
  expect(props.onPreferences).toHaveBeenCalledWith({
    storage_mode: "snapshots",
  });
  fireEvent.click(screen.getByRole("button", { name: /Report folder ·/ }));
  fireEvent.click(screen.getByRole("button", { name: "Clear chart folder" }));
  expect(props.onChooseOutput).toHaveBeenCalledWith("report_directory");
  expect(props.onEdaSettings).toHaveBeenCalledWith(
    expect.objectContaining({ plots_directory: null }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Configure SQL" }));
  expect(props.onConfigure).toHaveBeenCalledWith("SQL Lab");
});

it("browses, saves and restores each type of configuration in a bounded library", () => {
  const props = setup();
  fireEvent.click(
    screen.getByRole("button", { name: "Next saved configurations" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Load query Query 1" }));
  expect(props.onLoadQuery).toHaveBeenCalledWith("SELECT 1", ["data"]);
  fireEvent.change(screen.getByLabelText("Query name"), {
    target: { value: "New query" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save current query" }));
  expect(props.onProject).toHaveBeenLastCalledWith(
    expect.objectContaining({
      queries: expect.arrayContaining([
        { name: "New query", query: "SELECT 42", tables: ["data"] },
      ]),
    }),
  );
  fireEvent.change(screen.getByLabelText("Library collection"), {
    target: { value: "Pipelines" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Load pipeline Saved pipeline" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Save current pipeline" }),
  );
  expect(props.onLoadPipeline).toHaveBeenCalledWith(props.currentPipeline);
  fireEvent.change(screen.getByLabelText("Library collection"), {
    target: { value: "Contracts" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Load contract Contract 1" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Save current contract" }),
  );
  expect(props.onLoadContract).toHaveBeenCalledWith(props.currentContract);
});

it("opens bounded run details with keyboard containment and restores focus to the opener", () => {
  const props = setup();
  fireEvent.change(screen.getByLabelText("Library collection"), {
    target: { value: "Runs" },
  });
  const opener = screen.getByRole("button", { name: "Run details" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Saved run details" });
  const close = within(dialog).getByRole("button", {
    name: "Close run details",
  });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  const next = within(dialog).getByRole("button", { name: "Next run notes" });
  expect(document.activeElement).toBe(next);
  fireEvent.keyDown(next, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
  fireEvent.click(
    screen.getByRole("button", { name: "Repeat workflow (same outputs)" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete history entry" }));
  expect(props.onReplayRun).toHaveBeenCalledWith("run-1");
  expect(props.onDeleteRun).toHaveBeenCalledWith("run-1");
});
