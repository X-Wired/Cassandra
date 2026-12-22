import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import {
  readRecentProjects,
  RECENT_PROJECTS_KEY,
} from "../features/projects/recentProjects";
import { App } from "./App";
import {
  chooseDataFiles,
  chooseDirectory,
  chooseFile,
  saveFile,
  native,
} from "../shared/native/commands";
import {
  makeJob,
  makeProject,
  makeResponse,
  makeRun,
  makeScatter,
  deferred,
} from "../test/fixtures";
import {
  makeQualityContract,
  makeQualityReport,
  makeQualitySource,
} from "../test/quality";
import { makeComparison } from "../test/comparison";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { ALL_DATASETS, asPlotDataset } from "../features/eda/exploration";
import { makeEdaProfile } from "../test/edaProfile";
import {
  defaultReadOptions,
  defaultPipeline,
  type FileMenuAction,
  type JobUpdate,
  type OpenProject,
} from "../shared/native/types";
vi.mock("../features/pipelines/PipelineCanvas", () => ({
  PipelineCanvas: () => <div>Pipeline canvas surface</div>,
}));
vi.mock("../shared/native/commands", () => ({
  native: {
    configureFileMenu: vi.fn(),
    confirmProjectClose: vi.fn(),
    exitApplication: vi.fn(),
    subscribeFileMenu: vi.fn(),
    capabilities: vi.fn(),
    preferences: vi.fn(),
    subscribe: vi.fn(),
    createProject: vi.fn(),
    openProject: vi.fn(),
    discoverProjectSources: vi.fn(),
    inspectSqlSchema: vi.fn(),
    discoverDatabases: vi.fn(),
    importDatabase: vi.fn(),
    saveProject: vi.fn(),
    close: vi.fn(),
    getJob: vi.fn(),
    cancel: vi.fn(),
    inspectSource: vi.fn(),
    readContract: vi.fn(),
    discoverQualityContracts: vi.fn(),
    writeContract: vi.fn(),
    start: vi.fn(),
    replayRun: vi.fn(),
    exploreCatalog: vi.fn(),
    plotDensity: vi.fn(),
    plotScatter: vi.fn(),
    plotRelationship: vi.fn(),
    plotChart: vi.fn(),
    openSelection: vi.fn(),
    selectionPreview: vi.fn(),
    exportSelection: vi.fn(),
    compare: vi.fn(),
    inspect: vi.fn(),
    subscribeFileDrop: vi.fn(),
  },
  chooseDataFiles: vi.fn(),
  chooseDirectory: vi.fn(),
  chooseFile: vi.fn(),
  saveFile: vi.fn(),
  DATA_EXTENSIONS: [],
}));
let emitMenu: (action: FileMenuAction) => void;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(native.subscribeFileDrop).mockResolvedValue(vi.fn());
  vi.mocked(native.saveProject).mockResolvedValue();
  vi.mocked(native.writeContract).mockResolvedValue();
  vi.mocked(native.discoverQualityContracts).mockResolvedValue([]);
  vi.mocked(native.capabilities).mockResolvedValue({
    schema_version: 2,
    large_file_bytes: 1000000000,
    default_batch_rows: 65536,
    modes: ["auto", "in_memory", "chunked"],
    incremental_formats: ["csv"],
    limits: {
      memory_bytes: 1024,
      temp_bytes: 2048,
      max_jobs: 1,
      max_queued_jobs: 32,
    },
    cancellation: "Cooperative",
  });
  vi.mocked(native.preferences).mockResolvedValue({
    storage_mode: "references",
  });
  vi.mocked(native.subscribe).mockResolvedValue(vi.fn());
  vi.mocked(native.close).mockResolvedValue();
  vi.mocked(native.cancel).mockResolvedValue();
  vi.mocked(native.configureFileMenu).mockResolvedValue();
  vi.mocked(native.subscribeFileMenu).mockImplementation(async (onAction) => {
    emitMenu = onAction;
    return vi.fn<() => void>();
  });
  vi.mocked(native.confirmProjectClose).mockResolvedValue("cancel");
  vi.mocked(native.exitApplication).mockResolvedValue();
});

it("reopens the latest project once at startup under StrictMode and shows three recents after closing", async () => {
  localStorage.setItem(
    RECENT_PROJECTS_KEY,
    JSON.stringify([
      { path: "D:/latest", name: "Latest", openedAt: 3 },
      { path: "D:/second", name: "Second", openedAt: 2 },
      { path: "D:/third", name: "Third", openedAt: 1 },
    ]),
  );
  const opening = deferred<OpenProject>();
  vi.mocked(native.openProject).mockReturnValueOnce(opening.promise);
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  await waitFor(() => expect(native.openProject).toHaveBeenCalledTimes(1));
  expect(native.openProject).toHaveBeenCalledWith("D:/latest");
  expect(
    screen.getByRole("heading", { name: "Opening recent project…" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open project" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(chooseDirectory).not.toHaveBeenCalled();
  await act(async () =>
    opening.resolve({
      project: { ...makeProject(), name: "Latest restored" },
      sources: [],
    }),
  );
  await screen.findByRole("region", { name: "Project configuration" });
  expect(screen.queryByRole("region", { name: /Recent projects/ })).toBeNull();
  act(() => emitMenu("close_project"));
  const recent = await screen.findByRole("region", { name: /Recent projects/ });
  expect(
    within(recent)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    "Open recent project Latest restored",
    "Open recent project Second",
    "Open recent project Third",
  ]);
  expect(native.openProject).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("heading", { name: "Open a project or file" }),
  ).toBeTruthy();
});

it("leaves the welcome screen usable when startup restoration fails and opens an older recent directly", async () => {
  localStorage.setItem(
    RECENT_PROJECTS_KEY,
    JSON.stringify([
      { path: "D:/missing", name: "Missing", openedAt: 3 },
      { path: "D:/available", name: "Available", openedAt: 2 },
      { path: "D:/third", name: "Third", openedAt: 1 },
    ]),
  );
  vi.mocked(native.openProject)
    .mockRejectedValueOnce(new Error("Project folder was moved"))
    .mockResolvedValueOnce({
      project: { ...makeProject(), name: "Available" },
      sources: [],
    });
  render(<App />);
  const failure = await screen.findByRole("alert", { name: "Action failed" });
  expect(failure.textContent).toContain(
    "Could not reopen recent project D:/missing",
  );
  const recent = screen.getByRole("region", { name: /Recent projects/ });
  const available = within(recent).getByRole("button", {
    name: "Open recent project Available",
  });
  await waitFor(() => expect(available).toHaveProperty("disabled", false));
  fireEvent.click(available);
  await screen.findByRole("region", { name: "Project configuration" });
  expect(native.openProject).toHaveBeenLastCalledWith("D:/available");
  expect(chooseDirectory).not.toHaveBeenCalled();
  expect(readRecentProjects().map((project) => project.path)).toEqual([
    "D:/available",
    "D:/missing",
    "D:/third",
  ]);
});

it("persists a newly created project and reopens it on a new application mount", async () => {
  const loaded = {
    project: { ...makeProject(), name: "Created project" },
    sources: [],
  };
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/created");
  vi.mocked(native.createProject).mockResolvedValueOnce(loaded);
  vi.mocked(native.openProject).mockResolvedValueOnce(loaded);
  const first = render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Create project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  expect(readRecentProjects()[0]).toMatchObject({
    path: "D:/created",
    name: "Created project",
  });
  fireEvent.change(screen.getByLabelText("Project name"), {
    target: { value: "Renamed project" },
  });
  await waitFor(() =>
    expect(readRecentProjects()[0].name).toBe("Renamed project"),
  );
  first.unmount();
  render(<App />);
  await screen.findByRole("region", { name: "Project configuration" });
  expect(native.openProject).toHaveBeenCalledTimes(1);
  expect(native.openProject).toHaveBeenCalledWith("D:/created");
  expect(native.createProject).toHaveBeenCalledTimes(1);
});

it("ignores a skipped startup response after manually opening another recent project", async () => {
  localStorage.setItem(
    RECENT_PROJECTS_KEY,
    JSON.stringify([
      { path: "D:/slow", name: "Slow project", openedAt: 2 },
      { path: "D:/other", name: "Other project", openedAt: 1 },
    ]),
  );
  const startup = deferred<OpenProject>();
  vi.mocked(native.openProject)
    .mockReturnValueOnce(startup.promise)
    .mockResolvedValueOnce({
      project: { ...makeProject(), name: "Other project" },
      sources: [],
    });
  render(<App />);
  await waitFor(() =>
    expect(native.openProject).toHaveBeenCalledWith("D:/slow"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Skip reopening" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Open recent project Other project" }),
  );
  await screen.findByRole("region", { name: "Project configuration" });
  await act(async () =>
    startup.resolve({
      project: { ...makeProject(), name: "Late startup project" },
      sources: [],
    }),
  );
  expect(screen.getByLabelText("Project name")).toHaveProperty(
    "value",
    "Other project",
  );
  expect(readRecentProjects()[0].path).toBe("D:/other");
  expect(chooseDirectory).not.toHaveBeenCalled();
});

it("shows autosave failures in the notification overlay and retains Retry save", async () => {
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({
    project: makeProject(),
    sources: [],
  });
  const { container } = render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  const project = await screen.findByRole("region", {
    name: "Project configuration",
  });
  vi.mocked(native.saveProject).mockRejectedValueOnce(
    new Error("The disk is full."),
  );
  fireEvent.change(within(project).getByLabelText("Project name"), {
    target: { value: "Updated project" },
  });
  const toast = await screen.findByRole("alert", { name: "Autosave failed" });
  expect(within(toast).getByText("The disk is full.")).toBeTruthy();
  expect(container.contains(toast)).toBe(false);
  expect(container.querySelector(".notice")).toBeNull();
  expect(container.querySelector(".topbar")?.textContent).not.toContain(
    "Autosave failed",
  );
  fireEvent.click(within(toast).getByRole("button", { name: "Retry save" }));
  await waitFor(() =>
    expect(screen.queryByRole("alert", { name: "Autosave failed" })).toBeNull(),
  );
  expect(native.saveProject).toHaveBeenLastCalledWith(
    "D:/project",
    expect.objectContaining({ name: "Updated project" }),
  );
});

it("closes a project from the native menu and restores a fresh Overview", async () => {
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({
    project: makeProject(),
    sources: [],
  });
  render(<App />);
  await waitFor(() => expect(native.subscribeFileMenu).toHaveBeenCalled());
  act(() => emitMenu("open_project"));
  await screen.findByRole("region", { name: "Project configuration" });
  await waitFor(() =>
    expect(native.configureFileMenu).toHaveBeenLastCalledWith({
      hasProject: true,
      hasWorkspace: true,
      busy: false,
    }),
  );
  act(() => emitMenu("close_project"));
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "Project configuration" }),
    ).toBeNull(),
  );
  expect(screen.getByRole("button", { name: "Create project" })).toBeTruthy();
  expect(screen.getByText("Local workspace")).toBeTruthy();
  expect(native.confirmProjectClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "SQL Lab" }));
  expect(
    (screen.getByRole("textbox", { name: "SQL query" }) as HTMLTextAreaElement)
      .value,
  ).toBe("SELECT * FROM data LIMIT 100");
});

it.each(["save", "discard", "cancel"] as const)(
  "handles %s when autosave fails before closing",
  async (decision) => {
    vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
    vi.mocked(native.openProject).mockResolvedValue({
      project: makeProject(),
      sources: [],
    });
    vi.mocked(native.confirmProjectClose).mockResolvedValue(decision);
    vi.mocked(native.saveProject).mockRejectedValue(
      new Error("Project folder is read-only"),
    );
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Open project" }));
    const configuration = await screen.findByRole("region", {
      name: "Project configuration",
    });
    fireEvent.change(within(configuration).getByLabelText("Project name"), {
      target: { value: "Changed project" },
    });
    if (decision === "save")
      vi.mocked(native.saveProject)
        .mockReset()
        .mockRejectedValueOnce(new Error("Project folder is read-only"))
        .mockResolvedValue();
    act(() => emitMenu("close_project"));
    await waitFor(() =>
      expect(native.confirmProjectClose).toHaveBeenCalledTimes(1),
    );
    if (decision === "cancel") {
      expect(
        screen.getByRole("region", { name: "Project configuration" }),
      ).toBeTruthy();
      expect(screen.getByDisplayValue("Changed project")).toBeTruthy();
    } else {
      await waitFor(() =>
        expect(
          screen.queryByRole("region", { name: "Project configuration" }),
        ).toBeNull(),
      );
    }
    if (decision === "save") {
      expect(native.saveProject).toHaveBeenCalledWith(
        "D:/project",
        expect.objectContaining({ name: "Changed project" }),
      );
    }
  },
);

it("keeps the project open when saving before close fails", async () => {
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({
    project: makeProject(),
    sources: [],
  });
  vi.mocked(native.confirmProjectClose).mockResolvedValue("save");
  vi.mocked(native.saveProject).mockRejectedValue(
    new Error("Project folder is read-only"),
  );
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  const configuration = await screen.findByRole("region", {
    name: "Project configuration",
  });
  fireEvent.change(within(configuration).getByLabelText("Project name"), {
    target: { value: "Unsaved" },
  });
  fireEvent.keyDown(within(configuration).getByLabelText("Project name"), {
    key: "W",
    ctrlKey: true,
    shiftKey: true,
  });
  await screen.findByText("Project folder is read-only");
  expect(screen.getByDisplayValue("Unsaved")).toBeTruthy();
  expect(native.exitApplication).not.toHaveBeenCalled();
});
it("imports and attaches a SQL table without navigating to EDA or starting a profile job", async () => {
  const profile = makeEdaProfile();
  vi.mocked(chooseFile).mockResolvedValue("D:/extra.csv");
  vi.mocked(native.inspectSource).mockResolvedValue({
    path: "D:/extra.csv",
    fingerprint: { path: "D:/extra.csv", bytes: 100, modified_nanos: null },
    sheets: [],
    columns: [["id", "Int64"]],
    preview: profile.preview,
    read_options: defaultReadOptions(),
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "SQL Lab" }));
  fireEvent.click(screen.getByRole("button", { name: "Open dataset" }));
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Inspect source" }));
  fireEvent.click(await screen.findByRole("button", { name: "Import table" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("region", { name: "SQL workspace" })).toBeTruthy();
  expect(
    (screen.getByLabelText("Attach extra") as HTMLInputElement).checked,
  ).toBe(true);
  expect(native.start).not.toHaveBeenCalled();
  expect(native.capabilities).toHaveBeenCalledTimes(1);
});
it("restores a project query and storage configuration without starting jobs", async () => {
  const project = makeProject();
  project.storage_mode = "snapshots";
  if (project.workspace) {
    project.workspace.eda = {
      report_format: "static",
      report_directory: "D:/reports",
      plots_directory: null,
    };
  }
  vi.mocked(chooseDirectory).mockResolvedValue("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({
    project,
    sources: [{ id: "source-1", status: "changed" }],
  });
  render(<App />);
  expect(
    screen.queryByRole("tablist", { name: "Project sections" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  const section = await screen.findByRole("region", {
    name: "Project configuration",
  });
  expect(within(section).queryByRole("tablist")).toBeNull();
  expect(
    within(section).getByRole("region", { name: "Project settings" }),
  ).toBeTruthy();
  expect(
    within(section).getByRole("region", { name: "Analysis configuration" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("heading", { name: "Open a project or file" }),
  ).toBeNull();
  expect(within(section).getByText("changed")).toBeTruthy();
  expect(within(section).getByDisplayValue("Static summary")).toBeTruthy();
  expect(within(section).getByText(/Report folder · D:\/reports/)).toBeTruthy();
  expect(within(section).getByDisplayValue("Test project")).toBeTruthy();
  expect(
    (within(section).getByLabelText("Save project runs") as HTMLSelectElement)
      .value,
  ).toBe("snapshots");
  fireEvent.click(screen.getByRole("button", { name: "SQL Lab" }));
  await waitFor(() =>
    expect(
      (
        screen.getByRole("textbox", {
          name: "SQL query",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("SELECT id FROM data"),
  );
  expect(screen.getByText("changed")).toBeTruthy();
  expect(native.getJob).not.toHaveBeenCalled();
});

it("creates a project and saves multiple file and folder sources with the chosen storage mode", async () => {
  vi.mocked(chooseDirectory)
    .mockResolvedValueOnce("D:/project")
    .mockResolvedValueOnce("D:/inputs");
  vi.mocked(native.createProject).mockResolvedValue({
    project: { ...makeProject(), catalog: [], workspace: null },
    sources: [],
  });
  const files = ["D:/sales.csv", "D:/inventory.csv"];
  const fingerprint = (path: string) => ({
    path,
    bytes: 10,
    modified_nanos: null,
  });
  vi.mocked(chooseDataFiles).mockResolvedValue(files);
  vi.mocked(native.discoverProjectSources)
    .mockResolvedValueOnce(files.map(fingerprint))
    .mockResolvedValueOnce([
      fingerprint(files[0]),
      fingerprint("D:/inputs/sales.csv"),
    ]);
  vi.mocked(native.saveProject).mockResolvedValue();
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Create project" }));
  const project = await screen.findByRole("region", {
    name: "Project configuration",
  });
  fireEvent.click(within(project).getByRole("button", { name: "Add files" }));
  await within(project).findByRole("option", { name: "inventory" });
  fireEvent.click(within(project).getByRole("button", { name: "Add folder" }));
  await within(project).findByRole("option", { name: "sales_2" });
  fireEvent.change(within(project).getByLabelText("Save project runs"), {
    target: { value: "snapshots" },
  });
  fireEvent.click(
    within(project).getByRole("button", { name: "Save project" }),
  );
  await screen.findByRole("status", { name: "Project saved" });
  expect(native.discoverProjectSources).toHaveBeenNthCalledWith(
    1,
    "D:/project",
    files,
  );
  expect(native.discoverProjectSources).toHaveBeenNthCalledWith(
    2,
    "D:/project",
    ["D:/inputs"],
  );
  const saved = vi.mocked(native.saveProject).mock.lastCall![1];
  expect(saved.storage_mode).toBe("snapshots");
  expect(saved.catalog.map((entry) => entry.path)).toEqual([
    ...files,
    "D:/inputs/sales.csv",
  ]);
  expect(saved.workspace?.tables).toEqual(["sales", "inventory", "sales_2"]);
  expect(native.start).not.toHaveBeenCalled();
});

it("opens the single file steps in a standalone workspace", async () => {
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({
    project: makeProject(),
    sources: [],
  });
  vi.mocked(chooseFile).mockResolvedValueOnce("D:/solo.csv");
  vi.mocked(native.inspectSource).mockResolvedValue({
    path: "D:/solo.csv",
    fingerprint: { path: "D:/solo.csv", bytes: 100, modified_nanos: null },
    sheets: [],
    columns: [["id", "Int64"]],
    preview: makeEdaProfile().preview,
    read_options: defaultReadOptions(),
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  fireEvent.click(
    screen.getByRole("button", { name: "Or just open a single file" }),
  );
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Inspect source" }),
  );
  fireEvent.click(
    await within(dialog).findByRole("button", { name: "Open file" }),
  );
  const steps = await screen.findByRole("region", {
    name: "Single file workflow",
  });
  expect(
    within(steps).getByRole("button", { name: "Explore solo" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("region", { name: "Project configuration" }),
  ).toBeNull();
  expect(screen.queryByText("D:/data.csv")).toBeNull();
  expect(native.saveProject).not.toHaveBeenCalled();
  expect(native.start).not.toHaveBeenCalled();
});

it("autosaves dropped sources without an extra file dialog or manual save", async () => {
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({
    project: makeProject(),
    sources: [],
  });
  vi.mocked(native.discoverProjectSources).mockResolvedValue([
    { path: "D:/folder/extra.csv", bytes: 10, modified_nanos: null },
  ]);
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  const area = await screen.findByRole("region", { name: "Project data" });
  vi.spyOn(area, "getBoundingClientRect").mockReturnValue({
    left: 0,
    right: 200,
    top: 0,
    bottom: 200,
    width: 200,
    height: 200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  act(() =>
    vi.mocked(native.subscribeFileDrop).mock.lastCall![0]({
      type: "drop",
      position: new PhysicalPosition(50, 50),
      paths: ["D:/folder"],
    }),
  );
  await waitFor(() =>
    expect(native.saveProject).toHaveBeenCalledWith(
      "D:/project",
      expect.objectContaining({
        catalog: expect.arrayContaining([
          expect.objectContaining({
            alias: "extra",
            path: "D:/folder/extra.csv",
          }),
        ]),
      }),
    ),
  );
  expect(native.discoverProjectSources).toHaveBeenCalledWith("D:/project", [
    "D:/folder",
  ]);
  expect(chooseDataFiles).not.toHaveBeenCalled();
});

it("flushes a query draft when navigating away and closes with an automatic save", async () => {
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({
    project: makeProject(),
    sources: [],
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  fireEvent.click(screen.getByRole("button", { name: "SQL Lab" }));
  fireEvent.change(screen.getByRole("textbox", { name: "SQL query" }), {
    target: { value: "SELECT 42" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Overview" }));
  await waitFor(() =>
    expect(native.saveProject).toHaveBeenCalledWith(
      "D:/project",
      expect.objectContaining({
        workspace: expect.objectContaining({ query: "SELECT 42" }),
      }),
    ),
  );
  act(() => emitMenu("close_project"));
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "Project configuration" }),
    ).toBeNull(),
  );
  expect(native.confirmProjectClose).not.toHaveBeenCalled();
});

it.each(["succeeded", "failed", "cancelled", "preflight"] as const)(
  "records and persists a %s SQL attempt and restores it without executing",
  async (outcome) => {
    vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
    vi.mocked(native.openProject).mockResolvedValue({
      project: makeProject(),
      sources: [],
    });
    vi.mocked(native.inspect).mockResolvedValue(makeRun().plan);
    vi.mocked(native.start).mockResolvedValue("query-job");
    const response = makeResponse();
    response.run.workflow = "query";
    const preview = makeEdaProfile().preview;
    response.run.result_schema = preview.column_names.map((name) => [
      name,
      "Int64",
    ]);
    response.result = {
      kind: "query",
      preview: { ...preview, total_rows: preview.rows.length },
      output_path: null,
    };
    const job = makeJob(
      "query-job",
      outcome === "preflight" ? "failed" : outcome,
    );
    job.result = outcome === "succeeded" ? response : null;
    job.error =
      outcome === "failed"
        ? { code: "sql", message: "Unknown column", recoverable: true }
        : null;
    vi.mocked(native.getJob).mockResolvedValue(job);
    if (outcome === "preflight")
      vi.mocked(native.inspect).mockRejectedValueOnce(new Error("Invalid SQL"));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Open project" }));
    await screen.findByRole("region", { name: "Project configuration" });
    fireEvent.click(screen.getByRole("button", { name: "SQL Lab" }));
    fireEvent.change(screen.getByRole("textbox", { name: "SQL query" }), {
      target: { value: "SELECT id FROM data WHERE id > 1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run query" }));
    fireEvent.click(screen.getByRole("button", { name: "History (1)" }));
    const panel = screen.getByRole("region", { name: "Query history" });
    await within(panel).findByText(
      outcome === "preflight" ? "failed" : outcome,
    );
    await waitFor(() =>
      expect(
        vi.mocked(native.saveProject).mock.lastCall?.[1].workspace
          ?.query_history?.[0],
      ).toMatchObject({
        query: "SELECT id FROM data WHERE id > 1",
        tables: ["data"],
        status: outcome === "preflight" ? "failed" : outcome,
      }),
    );
    const attempts = vi.mocked(native.start).mock.calls.length;
    fireEvent.change(screen.getByRole("textbox", { name: "SQL query" }), {
      target: { value: "SELECT 0" },
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Load query" }));
    expect(
      (
        screen.getByRole("textbox", {
          name: "SQL query",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("SELECT id FROM data WHERE id > 1");
    expect(native.start).toHaveBeenCalledTimes(attempts);
    if (outcome === "preflight") expect(native.start).not.toHaveBeenCalled();
    else
      expect(
        vi.mocked(native.saveProject).mock.invocationCallOrder[0],
      ).toBeLessThan(vi.mocked(native.start).mock.invocationCallOrder[0]);
  },
);

it("saves the final cancellation outcome before exiting with a running query", async () => {
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({
    project: makeProject(),
    sources: [],
  });
  vi.mocked(native.inspect).mockResolvedValue(makeRun().plan);
  vi.mocked(native.start).mockResolvedValue("closing-query");
  let cancelled = false;
  vi.mocked(native.getJob).mockImplementation(async () =>
    makeJob("closing-query", cancelled ? "cancelled" : "running"),
  );
  vi.mocked(native.cancel).mockImplementation(async () => {
    cancelled = true;
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  fireEvent.click(screen.getByRole("button", { name: "SQL Lab" }));
  fireEvent.click(screen.getByRole("button", { name: "Run query" }));
  await waitFor(() =>
    expect(native.getJob).toHaveBeenCalledWith("closing-query"),
  );
  act(() => emitMenu("exit"));
  await waitFor(() => expect(native.exitApplication).toHaveBeenCalledOnce());
  expect(
    vi.mocked(native.saveProject).mock.lastCall?.[1].workspace
      ?.query_history?.[0].status,
  ).toBe("cancelled");
  const saveOrder = vi.mocked(native.saveProject).mock.invocationCallOrder;
  expect(saveOrder[saveOrder.length - 1]).toBeLessThan(
    vi.mocked(native.exitApplication).mock.invocationCallOrder[0],
  );
});

it("includes a query repeated from project runs in the SQL history", async () => {
  const project = makeProject(),
    run = makeRun();
  run.workflow = "query";
  run.configuration = {
    kind: "query",
    request: {
      query: "SELECT id FROM data WHERE id = 5",
      tables: [
        {
          name: "data",
          path: "D:/data.csv",
          read_options: defaultReadOptions(),
        },
      ],
      output_path: null,
    },
  };
  project.history = [{ run, profile: null, sample_file: null, sources: [] }];
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({ project, sources: [] });
  vi.mocked(native.replayRun).mockResolvedValue("replay-query");
  vi.mocked(native.getJob).mockResolvedValue(makeJob("replay-query", "failed"));
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  const configuration = await screen.findByRole("region", {
    name: "Project configuration",
  });
  fireEvent.change(within(configuration).getByLabelText("Library collection"), {
    target: { value: "Runs" },
  });
  fireEvent.click(
    within(configuration).getByRole("button", {
      name: "Repeat workflow (same outputs)",
    }),
  );
  await waitFor(() =>
    expect(
      vi.mocked(native.saveProject).mock.lastCall?.[1].workspace
        ?.query_history?.[0],
    ).toMatchObject({
      query: "SELECT id FROM data WHERE id = 5",
      tables: ["data"],
      status: "failed",
      job_id: "replay-query",
    }),
  );
  expect(native.replayRun).toHaveBeenCalledWith("D:/project", run.run_id);
  expect(native.start).not.toHaveBeenCalled();
});

it("compares every dataset in Sample and Full and requests full density for the selected pair", async () => {
  const project = makeProject();
  project.catalog.push({
    ...project.catalog[0],
    id: "source-2",
    alias: "other",
    path: "D:/other.csv",
  });
  const sample = project.catalog.map((source) => ({
    ...asPlotDataset(makeEdaProfile(), source.alias),
    source_id: source.id,
    path: source.path,
  }));
  const full = sample.map((source) => ({
    ...source,
    coverage: "full" as const,
    pairplot: null,
  }));
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({ project, sources: [] });
  vi.mocked(native.exploreCatalog).mockImplementation(
    async (_sources, _options, coverage) => coverage,
  );
  vi.mocked(native.plotDensity).mockResolvedValue("density");
  vi.mocked(native.plotScatter).mockResolvedValue("scatter");
  vi.mocked(native.getJob).mockImplementation(async (id) => {
    const job = makeJob(id);
    job.kind =
      id === "density"
        ? "plot_density"
        : id === "scatter"
          ? "plot_scatter"
          : "catalog_exploration";
    job.result =
      id === "density"
        ? {
            x: "revenue",
            y: "quantity",
            grids: project.catalog.map((source) => ({
              source_id: source.id,
              alias: source.alias,
              x_edges: [0, 1],
              y_edges: [0, 1],
              counts: [[120000]],
              paired_rows: 120000,
              total_rows: 120000,
            })),
            failures: [],
          }
        : id === "scatter"
          ? makeScatter("full")
          : { datasets: id === "full" ? full : sample, failures: [] };
    return job;
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  fireEvent.click(screen.getByRole("button", { name: "EDA" }));
  fireEvent.change(screen.getByLabelText("Active EDA dataset"), {
    target: { value: ALL_DATASETS },
  });
  await screen.findByRole("region", { name: "Distributions" });
  expect(native.exploreCatalog).toHaveBeenCalledWith(
    project.catalog,
    expect.objectContaining({ row_limit: null }),
    "sample",
  );
  fireEvent.change(screen.getByLabelText("Plot data scope"), {
    target: { value: "full" },
  });
  await waitFor(() => expect(screen.getAllByText("FULL DATA")).toHaveLength(2));
  expect(native.exploreCatalog).toHaveBeenLastCalledWith(
    project.catalog,
    expect.objectContaining({ row_limit: null }),
    "full",
  );
  fireEvent.change(screen.getByLabelText("Distribution view"), {
    target: { value: "Scatter plot" },
  });
  await screen.findByRole("img", {
    name: "Full-data scatter plot of revenue and quantity",
  });
  expect(native.plotScatter).toHaveBeenCalledWith(
    project.catalog,
    expect.objectContaining({ row_limit: null }),
    "revenue",
    "quantity",
    "full",
  );
  fireEvent.change(screen.getByLabelText("Relationship view"), {
    target: { value: "Scatter density" },
  });
  await screen.findByRole("img", {
    name: "Full-data density of revenue and quantity",
  });
  expect(native.plotDensity).toHaveBeenCalledWith(
    project.catalog,
    expect.objectContaining({ row_limit: null }),
    "revenue",
    "quantity",
  );
  fireEvent.click(screen.getByRole("button", { name: "Record" }));
  expect(screen.getByRole("region", { name: "Record" })).toBeTruthy();
  const navigation = screen.getByRole("navigation");
  const labels = within(navigation)
    .getAllByRole("button")
    .map((button) => button.textContent);
  expect(labels).not.toContain("Projects");
  expect(labels.slice(-5)).toEqual([
    "Compare",
    "Machine Learning",
    "Neural Network Lab",
    "Convert",
    "Record",
  ]);
});

it("moves report export to Convert and lets it run without first opening an EDA profile", async () => {
  vi.mocked(chooseDirectory)
    .mockResolvedValueOnce("D:/project")
    .mockResolvedValueOnce("D:/reports");
  vi.mocked(native.openProject).mockResolvedValue({
    project: makeProject(),
    sources: [],
  });
  vi.mocked(native.inspect).mockResolvedValue(makeRun().plan);
  vi.mocked(native.start).mockResolvedValue("report-job");
  vi.mocked(native.getJob).mockResolvedValue(makeJob("report-job"));
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  fireEvent.click(screen.getByRole("button", { name: "Convert" }));
  const reports = screen.getByRole("region", { name: "Reports & charts" });
  fireEvent.click(
    within(reports).getByRole("button", { name: "Choose report folder" }),
  );
  await within(reports).findByRole("button", { name: "D:/reports" });
  fireEvent.click(
    within(reports).getByRole("button", { name: "Generate EDA" }),
  );
  await waitFor(() =>
    expect(native.start).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "eda",
        path: "D:/data.csv",
        interactive_report_path: "D:/reports/cassandra-dashboard.html",
      }),
      expect.anything(),
    ),
  );
});

it("compares local files in one page, tracks cancellation by job ID and preserves the last report on failure", async () => {
  const report = makeComparison();
  vi.mocked(chooseFile)
    .mockResolvedValueOnce("D:/reference.csv")
    .mockResolvedValueOnce("D:/current.csv")
    .mockResolvedValueOnce("D:/new.csv");
  let emit!: (job: JobUpdate) => void;
  vi.mocked(native.subscribe).mockImplementation(async (handler) => {
    emit = handler;
    return vi.fn<() => void>();
  });
  const start = deferred<string>();
  vi.mocked(native.compare)
    .mockReturnValueOnce(start.promise)
    .mockResolvedValueOnce("comparison-failed");
  vi.mocked(native.getJob).mockImplementation(async (id) => ({
    ...makeJob(id, id === "comparison-failed" ? "failed" : "running"),
    kind: "comparison",
    error:
      id === "comparison-failed"
        ? {
            code: "IO_ERROR",
            message: "File could not be read",
            recoverable: true,
          }
        : null,
  }));
  render(<App />);
  fireEvent.click(
    within(screen.getByRole("navigation")).getByRole("button", {
      name: "Compare",
    }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Choose reference file" }),
  );
  await screen.findByTitle("D:/reference.csv");
  fireEvent.click(screen.getByRole("button", { name: "Choose current file" }));
  await screen.findByTitle("D:/current.csv");
  fireEvent.click(screen.getByRole("button", { name: "Run comparison" }));
  expect(
    (screen.getByRole("button", { name: "Comparing…" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  await waitFor(() =>
    expect(native.compare).toHaveBeenCalledWith(
      expect.objectContaining({
        left: report.left_source,
        right: report.right_source,
      }),
    ),
  );
  await act(async () => start.resolve("comparison-job"));
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel comparison" }),
  );
  await waitFor(() =>
    expect(native.cancel).toHaveBeenCalledWith("comparison-job"),
  );
  await act(async () =>
    emit({ ...makeJob("comparison-job"), kind: "comparison", result: report }),
  );
  expect(
    screen.getByRole("img", { name: "Sample histogram for amount" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Choose current file" }));
  await screen.findByTitle("D:/new.csv");
  fireEvent.click(screen.getByRole("button", { name: "Compare again" }));
  await within(
    screen.getByRole("region", { name: "Compare workspace" }),
  ).findByText("File could not be read");
  expect(
    screen.getByRole("img", { name: "Sample histogram for amount" }),
  ).toBeTruthy();
  expect(
    screen.getByText("Last compared: reference.csv → current.csv"),
  ).toBeTruthy();
  expect(
    screen.getByText("Previous comparison · latest attempt failed"),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Cancel comparison" }),
  ).toBeNull();
});

it("converts from the four-card workspace with format-safe destinations and blocks duplicate starts during preflight", async () => {
  vi.mocked(chooseFile).mockResolvedValueOnce("D:/source.csv");
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/partitioned");
  vi.mocked(saveFile).mockResolvedValueOnce("D:/converted.csv");
  const inspection = deferred<ReturnType<typeof makeRun>["plan"]>();
  vi.mocked(native.inspect).mockReturnValue(inspection.promise);
  vi.mocked(native.start).mockResolvedValue("conversion-job");
  vi.mocked(native.getJob).mockResolvedValue({
    ...makeJob("conversion-job", "running"),
    kind: "workflow_v2",
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Convert" }));
  expect(
    (
      screen.getByRole("button", {
        name: "Start conversion",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Choose input file" }));
  await screen.findByText("D:/source.csv");
  fireEvent.change(screen.getByLabelText("Partition by"), {
    target: { value: "year" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Choose output folder" }));
  await screen.findByText("D:/partitioned");
  fireEvent.click(screen.getByRole("radio", { name: /CSV/ }));
  expect(screen.queryByText("D:/partitioned")).toBeNull();
  expect(
    (screen.getByLabelText("Partition by") as HTMLInputElement).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Choose output file" }));
  await screen.findByText("D:/converted.csv");
  expect(saveFile).toHaveBeenCalledWith("Converted dataset", "converted.csv");
  fireEvent.change(screen.getByLabelText("CSV/TSV separator"), {
    target: { value: ";" },
  });
  fireEvent.click(screen.getByLabelText("Tolerate parsing errors"));
  fireEvent.click(screen.getByRole("button", { name: "Start conversion" }));
  expect(
    (screen.getByRole("button", { name: "Converting…" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(native.start).not.toHaveBeenCalled();
  await act(async () => inspection.resolve(makeRun().plan));
  await waitFor(() =>
    expect(native.start).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "conversion",
        request: {
          input: "D:/source.csv",
          output: "D:/converted.csv",
          target: "csv",
          compression: "zstd",
          partition_by: [],
        },
        options: expect.objectContaining({
          source_options: expect.objectContaining({
            "*": { sheet: null, separator: ";", parse_errors: "tolerant" },
          }),
        }),
      }),
      undefined,
    ),
  );
  expect(
    (screen.getByRole("button", { name: "Converting…" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "View in Record" }));
  expect(screen.getByRole("region", { name: "Record" })).toBeTruthy();
});

it("tracks a native workflow job by ID in the desktop pipeline editor", async () => {
  const project = makeProject();
  if (!project.workspace) throw new Error("Project workspace missing");
  project.workspace.pipeline = {
    ...defaultPipeline(),
    sources: [{ name: "data", path: "D:/data.csv" }],
    sink: {
      path: "D:/result.parquet",
      compression: "snappy",
      partition_by: [],
    },
  };
  let emit!: (job: JobUpdate) => void;
  vi.mocked(native.subscribe).mockImplementation(async (handler) => {
    emit = handler;
    return vi.fn<() => void>();
  });
  const inspection = deferred<ReturnType<typeof makeRun>["plan"]>();
  vi.mocked(native.inspect).mockReturnValue(inspection.promise);
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({ project, sources: [] });
  vi.mocked(native.start).mockResolvedValue("pipeline-run");
  const running: JobUpdate = {
    ...makeJob("pipeline-run", "running"),
    kind: "workflow_v2",
    message: "Processing pipeline batches",
  };
  vi.mocked(native.getJob).mockResolvedValue(running);
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  fireEvent.click(
    within(screen.getByRole("navigation")).getByRole("button", {
      name: "Pipelines",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Run pipeline" }));
  expect(
    (screen.getByRole("button", { name: "Running…" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  await act(async () => inspection.resolve(makeRun().plan));
  await screen.findByText("Processing pipeline batches");
  fireEvent.click(screen.getByRole("button", { name: "Cancel run" }));
  await waitFor(() =>
    expect(native.cancel).toHaveBeenCalledWith("pipeline-run"),
  );
  const cancelled: JobUpdate = {
    ...running,
    status: "cancelled",
    message: "Cancelled",
  };
  vi.mocked(native.getJob).mockResolvedValue(cancelled);
  act(() => emit(cancelled));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Cancel run" })).toBeNull(),
  );
  expect(screen.getByRole("button", { name: "Run pipeline" })).toBeTruthy();
});

it("runs the saved quality snapshot and retains a strict-failure report in the column workspace", async () => {
  const project = makeProject();
  if (!project.workspace) throw new Error("Missing workspace");
  project.workspace.contract = makeQualityContract();
  project.workspace.contract_path = "D:/contract.yaml";
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({ project, sources: [] });
  vi.mocked(native.inspectSource).mockResolvedValue(
    makeQualitySource("D:/data.csv"),
  );
  vi.mocked(native.inspect).mockResolvedValue(makeRun().plan);
  vi.mocked(native.start).mockResolvedValue("quality-job");
  const response = makeResponse();
  response.failed = true;
  response.result = {
    kind: "validation",
    validation: { strict: true, failed: true, report: makeQualityReport() },
  };
  response.run = {
    ...makeRun(),
    workflow: "validation",
    status: "failed",
    quality: makeQualityReport(),
    configuration: {
      kind: "validation",
      dataset_path: "D:/data.csv",
      rules_path: "D:/contract.yaml",
      strict: true,
    },
  };
  vi.mocked(native.getJob).mockResolvedValue({
    ...makeJob("quality-job", "failed"),
    result: response,
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  fireEvent.click(
    within(screen.getByRole("navigation")).getByRole("button", {
      name: "Data Quality",
    }),
  );
  fireEvent.change(screen.getByLabelText("Catalog dataset"), {
    target: { value: "D:/data.csv" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save & validate" }));
  await screen.findByText("1 failed");
  expect(native.writeContract).toHaveBeenCalledWith(
    "D:/contract.yaml",
    makeQualityContract(),
  );
  expect(native.start).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "validation",
      dataset_path: "D:/data.csv",
      rules_path: "D:/contract.yaml",
      strict: true,
      options: expect.objectContaining({
        contracts: expect.objectContaining({
          "D:/contract.yaml": makeQualityContract(),
        }),
      }),
    }),
    expect.objectContaining({ path: "D:/project" }),
  );
  expect(screen.getByText(/Current settings/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Last report" }));
  expect(screen.getByText("Contract violations")).toBeTruthy();
});

it("releases a late sample result without changing the selected full-data dataset", async () => {
  const project = makeProject();
  project.catalog.push({
    ...project.catalog[0],
    id: "source-2",
    alias: "other",
    path: "D:/other.csv",
  });
  let emit!: (job: JobUpdate) => void;
  vi.mocked(native.subscribe).mockImplementation(async (handler) => {
    emit = handler;
    return vi.fn<() => void>();
  });
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({ project, sources: [] });
  vi.mocked(native.inspect).mockResolvedValue(makeRun().plan);
  vi.mocked(native.start).mockResolvedValue("pending-sample");
  vi.mocked(native.exploreCatalog).mockImplementation(
    async (sources) => `full-${sources[0].id}`,
  );
  vi.mocked(native.getJob).mockImplementation(async (id) => {
    if (id === "pending-sample") return makeJob(id, "running");
    const source = project.catalog.find(
      (source) => id === `full-${source.id}`,
    )!;
    return {
      ...makeJob(id),
      kind: "catalog_exploration",
      result: {
        datasets: [
          {
            ...asPlotDataset(makeEdaProfile(), source.alias),
            source_id: source.id,
            path: source.path,
            coverage: "full",
            pairplot: null,
          },
        ],
        failures: [],
      },
    };
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  fireEvent.click(screen.getByRole("button", { name: "EDA" }));
  fireEvent.change(screen.getByLabelText("Active EDA dataset"), {
    target: { value: "source-1" },
  });
  await waitFor(() =>
    expect(native.getJob).toHaveBeenCalledWith("pending-sample"),
  );
  fireEvent.change(screen.getByLabelText("Plot data scope"), {
    target: { value: "full" },
  });
  await screen.findByText("Full-data profile");
  fireEvent.change(screen.getByLabelText("Active EDA dataset"), {
    target: { value: "source-2" },
  });
  await waitFor(() =>
    expect(native.getJob).toHaveBeenCalledWith("full-source-2"),
  );
  await screen.findByText("Full-data profile");
  const late = makeJob("pending-sample");
  const response = makeResponse();
  response.result = {
    kind: "profile",
    profile: { ...makeEdaProfile(), path: "D:/data.csv" },
  };
  late.result = response;
  act(() => emit(late));
  await waitFor(() => expect(native.close).toHaveBeenCalledWith("dataset-1"));
  expect(
    (screen.getByLabelText("Active EDA dataset") as HTMLSelectElement).value,
  ).toBe("source-2");
  expect(
    (screen.getByLabelText("Plot data scope") as HTMLSelectElement).value,
  ).toBe("full");
});

it.each(["source", "sample"] as const)(
  "registers selected EDA data as a %s for downstream workflows",
  async (destination) => {
    const project = makeProject();
    const profile = makeEdaProfile();
    profile.path = project.catalog[0].path;
    const output = `D:/data_${destination}.parquet`;
    const source = makeQualitySource(output);
    source.preview.total_rows = 2;
    vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
    vi.mocked(native.openProject).mockResolvedValue({ project, sources: [] });
    vi.mocked(saveFile).mockResolvedValueOnce(output);
    vi.mocked(native.inspect).mockResolvedValue(makeRun().plan);
    vi.mocked(native.start).mockImplementation(async (request) =>
      "path" in request && request.path === output
        ? "sample-open"
        : "original-open",
    );
    vi.mocked(native.exportSelection).mockResolvedValue("selection-export");
    vi.mocked(native.selectionPreview).mockImplementation(
      async (id, offset, limit, columns) => ({
        dataset_id: id,
        offset,
        total_rows: profile.row_count,
        total_columns: profile.column_count,
        column_names: columns,
        row_count: Math.min(limit, 2),
        rows: [columns.map(() => "1"), columns.map(() => "2")],
      }),
    );
    vi.mocked(native.getJob).mockImplementation(async (id) => {
      if (id === "selection-export")
        return { ...makeJob(id), kind: "selection", result: source };
      const response = makeResponse(id);
      const next =
        id === "sample-open"
          ? {
              ...profile,
              dataset_id: "sample-dataset",
              path: output,
              row_count: 2,
              preview: {
                ...profile.preview,
                dataset_id: "sample-dataset",
                total_rows: 2,
              },
            }
          : profile;
      response.result = { kind: "profile", profile: next };
      return { ...makeJob(id), kind: "open_dataset", result: response };
    });
    vi.mocked(native.inspectSource).mockResolvedValue(source);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Open project" }));
    await screen.findByRole("region", { name: "Project configuration" });
    fireEvent.click(screen.getByRole("button", { name: "EDA" }));
    fireEvent.change(screen.getByLabelText("Active EDA dataset"), {
      target: { value: project.catalog[0].id },
    });
    await screen.findByRole("region", { name: "Dataset" });
    fireEvent.pointerDown(await screen.findByLabelText("Select row 1"));
    fireEvent.pointerOver(screen.getByLabelText("Select row 2"));
    fireEvent.pointerUp(window);
    fireEvent.contextMenu(
      screen.getByRole("grid", { name: "Data preview cells" }),
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: `Add as a ${destination}` }),
    );
    await waitFor(() =>
      expect(native.exportSelection).toHaveBeenCalledWith(
        {
          dataset_id: profile.dataset_id,
          rows: null,
          row_range: { start: 0, end: 2 },
          columns: profile.exact_columns.map((column) => column.name),
        },
        output,
      ),
    );
    await waitFor(() =>
      expect(native.saveProject).toHaveBeenCalledWith(
        "D:/project",
        expect.objectContaining({
          catalog: expect.arrayContaining([
            expect.objectContaining({
              path: output,
              read_options: source.read_options,
            }),
          ]),
        }),
      ),
    );
    if (destination === "sample")
      await waitFor(() =>
        expect(native.start).toHaveBeenCalledWith(
          expect.objectContaining({
            kind: "open_dataset",
            path: output,
            options: expect.objectContaining({ row_limit: null }),
          }),
          expect.anything(),
        ),
      );
    fireEvent.click(screen.getByRole("button", { name: "Pipelines" }));
    const loaded = screen.getByLabelText("Loaded source") as HTMLSelectElement;
    const added = Array.from(loaded.options).find(
      (option) => option.textContent === `data_${destination}`,
    );
    expect(added).toBeTruthy();
    fireEvent.change(loaded, { target: { value: added!.value } });
    fireEvent.click(screen.getByRole("button", { name: "Data Quality" }));
    expect(
      Array.from(
        (screen.getByLabelText("Catalog dataset") as HTMLSelectElement).options,
      ).some((option) => option.value === output),
    ).toBe(true);
  },
);

it("uses the current cell range for All plots without saving a file and releases its temporary source", async () => {
  const project = makeProject();
  const original = makeEdaProfile();
  original.path = project.catalog[0].path;
  const selected = makeEdaProfile();
  selected.dataset_id = "selected-rows";
  selected.path = "D:/temporary/selected.parquet";
  selected.row_count = 3;
  selected.column_count = 2;
  selected.exact_columns = selected.exact_columns.slice(0, 2).map((column) => ({
    ...column,
    non_null_count: 3,
    finite_count: 3,
    null_count: 0,
    non_finite_count: 0,
  }));
  selected.preview = {
    ...selected.preview,
    dataset_id: selected.dataset_id,
    column_names: ["revenue", "quantity"],
    rows: [
      ["1", "2"],
      ["2", "3"],
      ["3", "4"],
    ],
    row_count: 3,
    total_rows: 3,
    total_columns: 2,
  };
  selected.sampling = { ...selected.sampling, sampled_rows: 3, total_rows: 3 };
  selected.sample_profile = {
    ...selected.sample_profile,
    dataset_id: selected.dataset_id,
    row_count: 3,
    column_count: 2,
    columns: selected.sample_profile.columns.slice(0, 2),
    preview: selected.preview,
  };
  const full = {
    ...asPlotDataset(selected, "Current selection", selected.dataset_id),
    coverage: "full" as const,
    pairplot: null,
  };
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/project");
  vi.mocked(native.openProject).mockResolvedValue({ project, sources: [] });
  vi.mocked(native.inspect).mockResolvedValue(makeRun().plan);
  vi.mocked(native.start).mockResolvedValue("open-original");
  vi.mocked(native.openSelection).mockResolvedValue("open-selected");
  vi.mocked(native.exploreCatalog).mockImplementation(async (sources) =>
    sources[0]?.id === selected.dataset_id ? "full-selected" : "full-original",
  );
  vi.mocked(native.plotScatter).mockResolvedValue("selected-scatter");
  vi.mocked(native.plotChart).mockResolvedValue("selected-configured-chart");
  vi.mocked(native.getJob).mockImplementation(async (id) => {
    if (id === "open-selected")
      return { ...makeJob(id), kind: "selection_dataset", result: selected };
    if (id === "selected-configured-chart")
      return {
        ...makeJob(id),
        kind: "plot_chart",
        result: makeScatter("full"),
      };
    if (id === "full-selected" || id === "full-original")
      return {
        ...makeJob(id),
        kind: "catalog_exploration",
        result: {
          datasets:
            id === "full-selected"
              ? [full]
              : [
                  {
                    ...asPlotDataset(original, "data", project.catalog[0].id),
                    coverage: "full",
                    pairplot: null,
                  },
                ],
          failures: [],
        },
      };
    if (id === "selected-scatter")
      return {
        ...makeJob(id),
        kind: "plot_scatter",
        result: {
          ...makeScatter("full"),
          datasets: [
            {
              source_id: selected.dataset_id,
              alias: "Current selection",
              total_rows: 3,
              paired_rows: 3,
              plotted_rows: 3,
            },
          ],
        },
      };
    const response = makeResponse();
    response.result = { kind: "profile", profile: original };
    return { ...makeJob(id), kind: "open_dataset", result: response };
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("region", { name: "Project configuration" });
  fireEvent.click(screen.getByRole("button", { name: "EDA" }));
  fireEvent.change(screen.getByLabelText("Active EDA dataset"), {
    target: { value: project.catalog[0].id },
  });
  const a1 = await screen.findByRole("gridcell", { name: /^A1:/ });
  fireEvent.pointerDown(a1);
  fireEvent.pointerOver(screen.getByRole("gridcell", { name: /^B3:/ }));
  fireEvent.pointerUp(window);
  fireEvent.change(screen.getByLabelText("Plot input"), {
    target: { value: "selection" },
  });
  await waitFor(() =>
    expect(native.openSelection).toHaveBeenCalledWith({
      dataset_id: original.dataset_id,
      rows: null,
      row_range: { start: 0, end: 3 },
      columns: ["revenue", "quantity"],
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Refresh selection" }),
    ).toHaveProperty("disabled", false),
  );
  fireEvent.change(screen.getByLabelText("Plot data scope"), {
    target: { value: "full" },
  });
  await waitFor(() =>
    expect(native.exploreCatalog).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          path: selected.path,
          id: selected.dataset_id,
        }),
      ],
      expect.objectContaining({ row_limit: null }),
      "full",
    ),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Refresh selection" }),
    ).toHaveProperty("disabled", false),
  );
  fireEvent.click(screen.getByRole("tab", { name: /Explore/ }));
  fireEvent.change(screen.getByLabelText("Distribution view"), {
    target: { value: "Scatter plot" },
  });
  await screen.findByRole("img", {
    name: "Full-data scatter plot of revenue and quantity",
  });
  expect(native.plotScatter).toHaveBeenCalledWith(
    [expect.objectContaining({ path: selected.path })],
    expect.anything(),
    "revenue",
    "quantity",
    "full",
  );
  expect(native.openSelection).toHaveBeenCalledTimes(1);
  fireEvent.click(
    screen.getByRole("button", { name: "Configure distributions chart" }),
  );
  fireEvent.change(screen.getByLabelText("Chart type"), {
    target: { value: "Line plot" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add series" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply chart" }));
  await waitFor(() =>
    expect(native.plotChart).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [
          expect.objectContaining({
            path: selected.path,
            id: selected.dataset_id,
          }),
        ],
        coverage: "full",
        kind: "line",
        series: expect.arrayContaining([
          expect.objectContaining({ x: "revenue", y: "quantity" }),
          expect.objectContaining({ x: "revenue", y: "revenue" }),
        ]),
      }),
    ),
  );
  expect(saveFile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: /Overview/ }));
  expect(screen.getByLabelText("Selected range").textContent).toBe("A1:B3");
  fireEvent.change(screen.getByLabelText("Plot input"), {
    target: { value: "dataset" },
  });
  await waitFor(() =>
    expect(native.close).toHaveBeenCalledWith(selected.dataset_id),
  );
});

it("adds SQL documents separately and opens the schema in EDA", async () => {
  vi.mocked(chooseDirectory).mockResolvedValue("D:/project");
  vi.mocked(native.createProject).mockResolvedValue({
    project: { ...makeProject(), catalog: [], workspace: null },
    sources: [],
  });
  vi.mocked(chooseDataFiles).mockResolvedValue(["D:/schema.sql"]);
  vi.mocked(native.discoverProjectSources).mockResolvedValue([
    { path: "D:/schema.sql", bytes: 42, modified_nanos: null },
  ]);
  vi.mocked(native.inspectSqlSchema).mockResolvedValue("schema-job");
  vi.mocked(native.getJob).mockResolvedValue({
    ...makeJob("schema-job"),
    kind: "sql_schema",
    status: "succeeded",
    result: {
      tables: [],
      foreign_keys: [],
      warnings: ["No supported tables."],
    },
  });
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Create project" }));
  const project = await screen.findByRole("region", {
    name: "Project configuration",
  });
  fireEvent.click(within(project).getByRole("button", { name: "Add files" }));
  fireEvent.click(
    await within(project).findByRole("button", { name: "View diagram" }),
  );
  const section = await screen.findByRole("tab", {
    name: /Entity relationships/,
  });
  expect(section.getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByText("No supported tables.")).toBeTruthy();
  const saved = vi.mocked(native.saveProject).mock.lastCall![1];
  expect(saved.catalog).toEqual([]);
  expect(saved.sql_documents).toEqual([
    { id: expect.any(String), path: "D:/schema.sql" },
  ]);
  expect(native.inspectSqlSchema).toHaveBeenCalledWith(
    "D:/project",
    saved.sql_documents?.[0].id,
  );
  expect(native.start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Overview" }));
  fireEvent.click(screen.getByRole("button", { name: "EDA" }));
  expect(
    screen.getByRole("tab", { name: /Overview/ }).getAttribute("aria-selected"),
  ).toBe("true");
});

it("imports selected SQLite tables into the same catalog as files", async () => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  vi.mocked(chooseDirectory).mockResolvedValue("D:/project");
  vi.mocked(native.createProject).mockResolvedValue({
    project: { ...makeProject(), catalog: [], workspace: null },
    sources: [],
  });
  vi.mocked(chooseFile).mockResolvedValue("D:/data.sqlite");
  vi.mocked(native.discoverDatabases).mockResolvedValue("discover-sqlite");
  vi.mocked(native.importDatabase).mockResolvedValue("import-sqlite");
  const table = { database: "main", schema: "main", table: "orders" };
  const connection = { engine: "sqlite" as const, path: "D:/data.sqlite" };
  vi.mocked(native.getJob).mockImplementation(async (id) => ({
    ...makeJob(id),
    kind: id === "discover-sqlite" ? "database_discovery" : "database_import",
    status: "succeeded",
    result:
      id === "discover-sqlite"
        ? { databases: ["main"], tables: [table], warnings: [] }
        : {
            entries: [
              {
                id: "db-orders",
                alias: "orders",
                path: "D:/project/database-sources/orders.parquet",
                fingerprint: null,
                read_options: defaultReadOptions(),
                database: { connection, table, connected: true },
              },
            ],
            warnings: [],
          },
  }));
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "Create project" }));
  const project = await screen.findByRole("region", {
    name: "Project configuration",
  });
  fireEvent.click(
    within(project).getByRole("button", { name: "Add database" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Add database" });
  fireEvent.change(within(dialog).getByLabelText("Engine"), {
    target: { value: "sqlite" },
  });
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Choose SQLite file" }),
  );
  await within(dialog).findByText("D:/data.sqlite");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Test and browse" }),
  );
  await within(dialog).findByLabelText("main / main / orders");
  fireEvent.change(within(dialog).getByLabelText("Import mode"), {
    target: { value: "connected" },
  });
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Import tables" }),
  );
  await within(project).findByRole("option", { name: "orders" });
  expect(
    within(project).getByRole("button", { name: "Refresh table" }),
  ).toBeTruthy();
  expect(native.importDatabase).toHaveBeenCalledWith(
    "D:/project",
    connection,
    [table],
    true,
    false,
  );
});
