import { useState, type ComponentProps } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { PipelinePage } from "./PipelinePage";
import { chooseFile, native, saveFile } from "../../shared/native/commands";
import {
  defaultPipeline,
  type PipelineConfig,
} from "../../shared/native/types";
import { makeJob, makeProject } from "../../test/fixtures";

vi.mock("./PipelineCanvas", () => ({
  PipelineCanvas: () => <div>Canvas surface</div>,
}));
vi.mock("../../shared/native/commands", () => ({
  chooseFile: vi.fn(),
  saveFile: vi.fn(),
  DATA_EXTENSIONS: ["csv", "parquet"],
  native: { readPipeline: vi.fn(), writePipeline: vi.fn() },
}));
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(native.writePipeline).mockResolvedValue();
});

function readyPipeline(): PipelineConfig {
  return {
    ...defaultPipeline(),
    sources: [{ name: "sales", path: "D:/sales.csv" }],
    sink: {
      path: "D:/result.parquet",
      compression: "snappy",
      partition_by: [],
    },
  };
}
function setup(
  initial = defaultPipeline(),
  overrides: Partial<ComponentProps<typeof PipelinePage>> = {},
) {
  const onRun = vi.fn(),
    onError = vi.fn(),
    onSaved = vi.fn();
  function Harness() {
    const [pipeline, setPipeline] = useState(initial);
    return (
      <>
        <PipelinePage
          pipeline={pipeline}
          onChange={setPipeline}
          onRun={() => onRun(pipeline)}
          onError={onError}
          onSaved={onSaved}
          results={<p>Retained output preview</p>}
          {...overrides}
        />
        <output aria-label="Current pipeline">
          {JSON.stringify(pipeline)}
        </output>
      </>
    );
  }
  render(<Harness />);
  const config = () =>
    JSON.parse(
      screen.getByLabelText("Current pipeline").textContent || "null",
    ) as PipelineConfig;
  return { onRun, onError, onSaved, config };
}
function inspector() {
  return within(screen.getByRole("complementary", { name: "Step settings" }));
}

it("uses a project's loaded CSV and keeps per-output rule lists independent", async () => {
  const project = makeProject();
  project.catalog[0].read_options.separator = ";";
  const { config, onRun } = setup(defaultPipeline(), {
    catalog: project.catalog,
  });
  fireEvent.change(screen.getByLabelText("Loaded project CSV"), {
    target: { value: project.catalog[0].id },
  });
  expect(config().sources[0]).toMatchObject({
    path: project.catalog[0].path,
    read_options: project.catalog[0].read_options,
  });
  expect(chooseFile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Output settings" }));
  expect(
    (inspector().getByLabelText("Compression") as HTMLSelectElement).value,
  ).toBe("uncompressed");
  vi.mocked(saveFile)
    .mockResolvedValueOnce("D:/primary.parquet")
    .mockResolvedValueOnce("D:/secondary.parquet");
  fireEvent.click(
    inspector().getByRole("button", { name: "Choose output file" }),
  );
  await waitFor(() => expect(config().sink.path).toBe("D:/primary.parquet"));
  fireEvent.click(inspector().getByRole("button", { name: "Add output" }));
  fireEvent.change(inspector().getByLabelText("Output name"), {
    target: { value: "Secondary" },
  });
  fireEvent.click(
    inspector().getByRole("button", { name: "Choose output file" }),
  );
  await waitFor(() =>
    expect(config().outputs?.[1].path).toBe("D:/secondary.parquet"),
  );
  fireEvent.change(inspector().getByLabelText("Apply shared steps through"), {
    target: { value: "0" },
  });
  fireEvent.change(inspector().getByLabelText("Add a step"), {
    target: { value: "limit" },
  });
  fireEvent.click(inspector().getByRole("button", { name: "+ Add step" }));
  fireEvent.change(inspector().getByLabelText("Rows"), {
    target: { value: "2" },
  });
  expect(config().outputs?.[1]).toMatchObject({
    from_step: 0,
    compression: "uncompressed",
    transformations: [{ action: "limit", n: 2 }],
  });
  expect(config().outputs?.[0].transformations).toEqual([]);
  expect(config().transformations).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Run pipeline" }));
  expect(onRun).toHaveBeenCalledWith(config());
});

it("starts with an actionable empty state and allows setting output before a source", async () => {
  const { config } = setup();
  expect(screen.getByText("Start with your data")).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Run pipeline" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(screen.queryByRole("tab", { name: "Joins" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Set up output first" }));
  vi.mocked(saveFile).mockResolvedValue("D:/output.parquet");
  fireEvent.click(screen.getByRole("button", { name: "Choose output file" }));
  await waitFor(() => expect(config().sink.path).toBe("D:/output.parquet"));
  vi.mocked(chooseFile).mockResolvedValue("D:/sales.csv");
  fireEvent.click(screen.getByRole("button", { name: "Add first source" }));
  await waitFor(() => expect(config().sources[0].path).toBe("D:/sales.csv"));
  expect(
    (screen.getByRole("button", { name: "Run pipeline" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  expect(screen.queryByText("Start with your data")).toBeNull();
});

it("edits the selected operation, validates it, and opens retained results when running", () => {
  const { config, onRun } = setup(readyPipeline());
  fireEvent.click(screen.getByRole("button", { name: "+ Add step" }));
  expect(inspector().getByText("Filter rows")).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Run pipeline" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.change(inspector().getByLabelText("Column"), {
    target: { value: "amount" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Run pipeline" }));
  expect(onRun).toHaveBeenCalledWith(config());
  expect(
    screen.getByText("Retained output preview").closest("[hidden]"),
  ).toBeNull();
  expect(screen.getByText("Current edits apply on the next run")).toBeTruthy();
});

it("keeps recipe selection with a reordered step and supports undo and redo", () => {
  const initial = readyPipeline();
  initial.transformations = [
    { action: "limit", n: 5 },
    { action: "drop_nulls", columns: ["amount"] },
  ];
  const { config } = setup(initial);
  fireEvent.click(screen.getByRole("button", { name: "Recipe" }));
  fireEvent.click(screen.getByRole("button", { name: /2\. Drop null rows/ }));
  fireEvent.click(screen.getByRole("button", { name: "Move step up" }));
  expect(config().transformations[0].action).toBe("drop_nulls");
  expect(inspector().getByText("Drop null rows")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(config().transformations).toEqual(initial.transformations);
  fireEvent.click(screen.getByRole("button", { name: "Redo" }));
  expect(config().transformations[0].action).toBe("drop_nulls");
  fireEvent.click(screen.getByRole("button", { name: "Remove step" }));
  expect(config().transformations).toEqual([{ action: "limit", n: 5 }]);
});

it("preserves imported joins and reading/storage options through rename and save", async () => {
  const imported = readyPipeline();
  imported.sources.push({
    name: "customers",
    path: "D:/customers.xlsx",
    read_options: {
      sheet: "Sheet2",
      separator: null,
      parse_errors: "tolerant",
    },
  });
  imported.joins = [
    { left: "sales", right: "customers", on: ["id"], how: "left" },
  ];
  imported.sink.compression = "zstd";
  imported.sink.partition_by = ["region"];
  imported.quality = { contract: "D:/quality.yaml", mode: "report" };
  vi.mocked(chooseFile).mockResolvedValue("D:/imported.yaml");
  vi.mocked(native.readPipeline).mockResolvedValue(imported);
  const { config, onSaved } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(config().joins).toEqual(imported.joins));
  fireEvent.change(inspector().getByLabelText("Table name"), {
    target: { value: "orders" },
  });
  expect(config().joins[0].left).toBe("orders");
  expect(
    (screen.getByRole("button", { name: "Remove source" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(screen.getByText("Unsaved changes")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith("D:/imported.yaml"));
  expect(native.writePipeline).toHaveBeenCalledWith(
    "D:/imported.yaml",
    config(),
  );
  expect(config().sources[1].read_options).toEqual(
    imported.sources[1].read_options,
  );
  expect(config().sink).toEqual(imported.sink);
  expect(config().quality).toEqual(imported.quality);
  expect(screen.getByText("All changes saved")).toBeTruthy();
});

it("keeps edits made while a file dialog is pending and undoes only the completed file action", async () => {
  let resolveFile: (value: string) => void = () => {};
  vi.mocked(chooseFile).mockReturnValue(
    new Promise((resolve) => {
      resolveFile = resolve;
    }),
  );
  const { config } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Add first source" }));
  fireEvent.change(screen.getByLabelText("Pipeline name"), {
    target: { value: "Latest title" },
  });
  await act(async () => resolveFile("D:/sales.csv"));
  expect(config().name).toBe("Latest title");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(config().sources).toEqual([]);
  expect(config().name).toBe("Latest title");
});

it("leaves the configuration intact when dialogs are cancelled or import fails", async () => {
  const { config, onError } = setup();
  vi.mocked(chooseFile).mockResolvedValueOnce(null);
  fireEvent.click(screen.getByRole("button", { name: "Add first source" }));
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Import" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  expect(config()).toEqual(defaultPipeline());
  vi.mocked(chooseFile).mockResolvedValue("D:/broken.yaml");
  const failure = new Error("Invalid pipeline file");
  vi.mocked(native.readPipeline).mockRejectedValue(failure);
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(onError).toHaveBeenCalledWith(failure));
  expect(config()).toEqual(defaultPipeline());
});

it("keeps an unapplied JSON draft when switching views and rejects malformed JSON", () => {
  const { config } = setup(readyPipeline());
  fireEvent.click(screen.getByRole("button", { name: "Advanced JSON" }));
  const editor = screen.getByRole("textbox", {
    name: "Complete pipeline JSON",
  });
  fireEvent.keyDown(editor, { key: "a", ctrlKey: true });
  fireEvent.change(editor, { target: { value: "{" } });
  fireEvent.click(screen.getByRole("button", { name: "Canvas" }));
  fireEvent.click(screen.getByRole("button", { name: "Advanced JSON" }));
  expect(
    (
      screen.getByRole("textbox", {
        name: "Complete pipeline JSON",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("{");
  fireEvent.click(screen.getByRole("button", { name: "Apply JSON" }));
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(config()).toEqual(readyPipeline());
});

it("does not cancel the previous job while the next run is preparing", () => {
  const job = {
    ...makeJob("previous-run", "succeeded"),
    message: "Previous run complete",
  };
  setup(readyPipeline(), { job, busy: true, onCancel: vi.fn() });
  expect(screen.queryByRole("button", { name: "Cancel run" })).toBeNull();
  expect(screen.getByText("Preparing pipeline execution…")).toBeTruthy();
});

it("retains active job cancellation", () => {
  const initial = readyPipeline();
  initial.quality = { contract: "", mode: "enforce" };
  const onCancel = vi.fn();
  const job = {
    ...makeJob("pipeline-job", "running"),
    kind: "pipeline",
    message: "Writing output",
  };
  setup(initial, { job, onCancel });
  expect(
    (screen.getByRole("button", { name: "Running…" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(screen.getByText("Writing output")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel run" }));
  expect(onCancel).toHaveBeenCalledWith("pipeline-job");
});
