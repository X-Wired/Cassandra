import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  defaultReadOptions,
  type CatalogEntry,
} from "../../shared/native/types";
import { native, saveFile } from "../../shared/native/commands";
import { neuralNative, type NeuralReport } from "../../shared/native/neural";
import { NeuralPage } from "./NeuralPage";

vi.mock("@xyflow/react", () => ({
  ReactFlow: () => <div />,
  Background: () => null,
  Controls: () => null,
  Position: { Left: "left", Right: "right" },
}));
vi.mock("../../shared/native/commands", () => ({
  native: { inspectSource: vi.fn(), cancel: vi.fn() },
  saveFile: vi.fn(),
}));
vi.mock("../../shared/native/neural", async (load) => ({
  ...(await load<typeof import("../../shared/native/neural")>()),
  neuralNative: {
    capabilities: vi.fn(),
    history: vi.fn(),
    report: vi.fn(),
    start: vi.fn(),
    score: vi.fn(),
    exportModel: vi.fn(),
  },
}));

const source: CatalogEntry = {
  id: "fixture",
  alias: "Measurements",
  path: "D:/measurements.csv",
  read_options: defaultReadOptions(),
  fingerprint: {
    path: "D:/measurements.csv",
    bytes: 105,
    modified_nanos: null,
  },
};
const scope = { kind: "session", id: "123" } as const;

const tab = (name: string) =>
  fireEvent.click(screen.getByRole("tab", { name }));

function setup(history: NeuralReport["summary"][] = []) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.mocked(neuralNative.history).mockResolvedValue(history);
  vi.mocked(neuralNative.capabilities).mockImplementation(async (engine) => ({
    engine,
    version: "1.0",
    error: null,
    devices:
      engine === "pytorch"
        ? [
            { id: "cpu", label: "CPU" },
            { id: "cuda:0", label: "NVIDIA test GPU" },
          ]
        : [{ id: "cpu", label: "CPU" }],
  }));
  vi.mocked(native.inspectSource).mockResolvedValue({
    path: source.path,
    sheets: [],
    columns: [
      ["x", "Float64"],
      ["color", "String"],
      ["target", "String"],
    ],
    fingerprint: { path: source.path, bytes: 105, modified_nanos: null },
    read_options: source.read_options,
    preview: {
      dataset_id: "inspection",
      column_names: [],
      rows: [],
      row_count: 0,
      offset: 0,
      total_rows: 0,
      total_columns: 0,
    },
  });
  render(
    <NeuralPage
      catalog={[source]}
      scope={scope}
      disabled={false}
      prepareSource={async () => {}}
      runScoringJob={async (start, accept) => {
        const id = await start();
        accept({
          jobId: id,
          kind: "neural_scoring",
          title: "Scoring with neural network",
          status: "succeeded",
          stage: "complete",
          result: {
            rows: 6,
            prediction: "predicted_target",
            probability: "predicted_target_probability",
            output: "D:/scored.parquet",
          },
        });
        return id;
      }}
      runJob={async (start, accept) => {
        const id = await start();
        accept({
          jobId: id,
          kind: "neural_training",
          title: "Training neural network",
          status: "succeeded",
          stage: "complete",
          result: { run: { id: "1-2-3" } },
        });
        return id;
      }}
    />,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("edits and reorders layers from the keyboard-accessible graph controls", async () => {
  setup();
  const graph = screen.getByLabelText("Select a layer");
  fireEvent.click(within(graph).getByRole("button", { name: "Dense 2" }));
  fireEvent.change(screen.getByLabelText("Units"), { target: { value: "48" } });
  fireEvent.click(screen.getByRole("button", { name: "Move earlier" }));
  expect(
    within(graph)
      .getByRole("button", { name: "Dense 1" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(screen.getByLabelText<HTMLInputElement>("Units").value).toBe("48");
  fireEvent.click(screen.getByRole("button", { name: "Add layer" }));
  expect(within(graph).getByRole("button", { name: "Dense 3" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove layer" }));
  expect(within(graph).queryByRole("button", { name: "Dense 3" })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Train" }).disabled,
  ).toBe(true);
  await waitFor(() =>
    expect(neuralNative.capabilities).toHaveBeenCalledWith("pytorch"),
  );
});

test("submits data techniques and preserves the editable draft after opening saved metrics", async () => {
  setup();
  tab("Training");
  expect(
    await screen.findByRole("option", { name: /NVIDIA test GPU/ }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Engine"), {
    target: { value: "tensorflow" },
  });
  await screen.findByText("TensorFlow 1.0");
  expect(screen.queryByRole("option", { name: /NVIDIA test GPU/ })).toBeNull();
  tab("Data");
  fireEvent.change(screen.getByLabelText("Catalog source"), {
    target: { value: "fixture" },
  });
  await screen.findByRole("checkbox", { name: /x.*Float64/ });
  fireEvent.change(screen.getByLabelText("Target"), {
    target: { value: "target" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: /x.*Float64/ }));
  tab("K-means");
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Add K-means features" }),
  );
  fireEvent.change(screen.getByLabelText("Clusters"), {
    target: { value: "1" },
  });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Train" }).disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("Clusters"), {
    target: { value: "4" },
  });
  fireEvent.change(screen.getByLabelText("Initialization"), {
    target: { value: "random" },
  });
  fireEvent.change(screen.getByLabelText("Derived features"), {
    target: { value: "membership" },
  });
  tab("Overfitting prevention");
  fireEvent.change(screen.getByLabelText(/Dropout rate/), {
    target: { value: "0.2" },
  });
  fireEvent.change(screen.getByLabelText(/L2 strength/), {
    target: { value: "0.001" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Early stopping" }));

  vi.mocked(neuralNative.start).mockImplementation(
    async (request, _, progress) => {
      const epoch = {
        epoch: 1,
        train_loss: 0.5,
        validation_loss: 0.6,
        train_score: 0.7,
        validation_score: 0.6,
      };
      const partitions = {
        train_rows: 6,
        validation_rows: 2,
        test_rows: 2,
        excluded_rows: 0,
        labels: ["a", "b"],
      };
      progress({ kind: "epoch", ...epoch });
      const report: NeuralReport = {
        protocol: 1,
        request,
        summary: {
          id: "1-2-3",
          task: "classification",
          engine: "tensorflow",
          status: "succeeded",
          source_alias: "Measurements",
          started_unix_ms: 1,
        },
        version: "1.0",
        device: { id: "cpu", label: "CPU" },
        partitions,
        epochs: [epoch],
        outcome: {
          evaluation: {
            kind: "classification",
            accuracy: 1,
            macro_f1: 1,
            matrix: [
              [1, 0],
              [0, 1],
            ],
          },
          weights: [[[0.2]], [[-0.1]], [[0.3]]],
          selection: { best_epoch: 1, stopped_early: true },
        },
        error: null,
      };
      vi.mocked(neuralNative.report).mockResolvedValue(report);
      return "job-1";
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "Train" }));
  expect(await screen.findByText("Test evaluation")).toBeTruthy();
  expect(screen.getByText(/Restored epoch 1/)).toBeTruthy();
  expect(neuralNative.start).toHaveBeenCalledWith(
    expect.objectContaining({
      engine: "tensorflow",
      device: "auto",
      target: "target",
      predictors: ["x"],
      data_options: {
        k_means: {
          clusters: 4,
          initialization: "random",
          features: "membership",
          max_iterations: 50,
        },
        overfitting: {
          dropout_rate: 0.2,
          l2: 0.001,
          early_stopping: { patience: 5, min_delta: 0.0001 },
        },
      },
    }),
    scope,
    expect.any(Function),
    expect.any(Function),
  );
  tab("Architecture");
  expect(
    screen.getByRole("table", { name: /weights by output/i }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add layer" })).toBeNull();
  expect(
    screen
      .getByLabelText<HTMLInputElement>(/Dropout rate/)
      .matches(":disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Back to draft" }));
  expect(screen.getByLabelText<HTMLInputElement>(/Dropout rate/).value).toBe(
    "0.2",
  );
  tab("Dataset");
  expect(screen.getByLabelText<HTMLSelectElement>("Target").value).toBe(
    "target",
  );
  expect(screen.getByRole("button", { name: "Add layer" })).toBeTruthy();
});

function savedReport(alias = "Measurements", id = "fixture"): NeuralReport {
  return {
    protocol: 1,
    request: {
      engine: "tensorflow",
      device: "cpu",
      task: "classification",
      source: {
        ...source,
        id,
        alias,
        fingerprint: { path: source.path, bytes: 105, modified_nanos: null },
      },
      predictors: ["x"],
      target: "target",
      hidden_layers: [{ units: 16, activation: "tanh" }],
      training: {
        optimizer: "sgd",
        learning_rate: 0.05,
        epochs: 12,
        batch_size: 64,
        seed: 7,
        validation_percent: 20,
        test_percent: 10,
      },
      data_options: {
        k_means: null,
        overfitting: { dropout_rate: 0.3, l2: 0, early_stopping: null },
      },
    },
    summary: {
      id: "9-9-9",
      task: "classification",
      engine: "tensorflow",
      status: "succeeded",
      source_alias: alias,
      started_unix_ms: 1,
    },
    version: "1.0",
    device: { id: "cpu", label: "CPU" },
    partitions: {
      train_rows: 6,
      validation_rows: 2,
      test_rows: 2,
      excluded_rows: 0,
      labels: ["a", "b"],
    },
    epochs: [],
    outcome: null,
    error: null,
  };
}

async function openSavedRun(report: NeuralReport) {
  vi.mocked(neuralNative.report).mockResolvedValue(report);
  setup([report.summary]);
  tab("History");
  fireEvent.click(
    await screen.findByRole("button", {
      name: new RegExp(report.summary.source_alias),
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Reuse settings" }),
  );
}

test("reuses a saved run's settings as an editable draft", async () => {
  await openSavedRun(savedReport());
  expect(screen.queryByRole("button", { name: "Reuse settings" })).toBeNull();
  tab("Training");
  expect(screen.getByLabelText<HTMLSelectElement>("Engine").value).toBe(
    "tensorflow",
  );
  expect(screen.getByLabelText<HTMLInputElement>("Epochs").value).toBe("12");
  expect(screen.getByLabelText<HTMLInputElement>("Seed").value).toBe("7");
  tab("Data");
  tab("Overfitting prevention");
  expect(screen.getByLabelText<HTMLInputElement>(/Dropout rate/).value).toBe(
    "0.3",
  );
  expect(
    screen
      .getByLabelText<HTMLInputElement>(/Dropout rate/)
      .matches(":disabled"),
  ).toBe(false);
  tab("Dataset");
  await screen.findByRole("checkbox", { name: /x.*Float64/ });
  expect(screen.getByLabelText<HTMLSelectElement>("Target").value).toBe(
    "target",
  );
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: /x.*Float64/ })
      .checked,
  ).toBe(true);
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Train" }).disabled,
    ).toBe(false),
  );
});

test("keeps reused settings but asks for a source when the original is gone", async () => {
  await openSavedRun(savedReport("Removed", "gone"));
  expect(
    await screen.findByText(/Removed is no longer in the catalog/),
  ).toBeTruthy();
  tab("Training");
  expect(screen.getByLabelText<HTMLInputElement>("Epochs").value).toBe("12");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Train" }).disabled,
  ).toBe(true);
});

function trainedReport(predictors = ["x"]): NeuralReport {
  const report = savedReport();
  report.request.predictors = predictors;
  report.outcome = {
    evaluation: {
      kind: "classification",
      accuracy: 1,
      macro_f1: 1,
      matrix: [
        [1, 0],
        [0, 1],
      ],
    },
    weights: [[[0.2]], [[0.3]]],
    selection: null,
  };
  return report;
}

async function openForScoring(report: NeuralReport) {
  vi.mocked(neuralNative.report).mockResolvedValue(report);
  setup([report.summary]);
  tab("History");
  fireEvent.click(await screen.findByRole("button", { name: /Measurements/ }));
  await screen.findByRole("button", { name: "Reuse settings" });
  tab("Score");
  fireEvent.change(screen.getByLabelText("Source to score"), {
    target: { value: "fixture" },
  });
}

test("offers text columns as predictors", async () => {
  setup();
  fireEvent.change(screen.getByLabelText("Catalog source"), {
    target: { value: "fixture" },
  });
  const color = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: /color.*String/,
  });
  expect(color.disabled).toBe(false);
  expect(screen.getByText(/one-hot encoded/)).toBeTruthy();
});

test("scores another catalog source with an opened run", async () => {
  vi.mocked(saveFile).mockResolvedValue("D:/scored.parquet");
  vi.mocked(neuralNative.score).mockResolvedValue("job-9");
  await openForScoring(trainedReport());
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: "Score…",
  });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  expect(
    await screen.findByText(/Scored 6 rows into D:\/scored.parquet/),
  ).toBeTruthy();
  expect(neuralNative.score).toHaveBeenCalledWith(
    scope,
    "9-9-9",
    expect.objectContaining({
      id: "fixture",
      fingerprint: expect.objectContaining({ path: source.path }),
    }),
    "D:/scored.parquet",
  );
  expect(saveFile).toHaveBeenCalledWith(
    "Save predictions",
    "Measurements-predictions.parquet",
    ["parquet", "csv"],
  );
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Back to draft" })
      .disabled,
  ).toBe(false);
});

test("explains which predictors a scored source lacks", async () => {
  await openForScoring(trainedReport(["x", "depth"]));
  expect(await screen.findByText("The source is missing depth.")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Score…" }).disabled,
  ).toBe(true);
});

test("asks for a saved run before scoring", () => {
  setup();
  tab("Score");
  expect(screen.getByText(/Open a successful run from History/)).toBeTruthy();
});
