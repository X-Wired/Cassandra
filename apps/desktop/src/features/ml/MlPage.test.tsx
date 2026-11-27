import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { native } from "../../shared/native/commands";
import type { MlReport, MlRequest, MlScope } from "../../shared/native/mlTypes";
import {
  defaultReadOptions,
  type JobUpdate,
  type SourceMetadata,
} from "../../shared/native/types";
import { makeProfile } from "../../test/fixtures";
import { MlPage } from "./MlPage";

vi.mock("../../shared/native/commands", () => ({
  native: {
    mlCapabilities: vi.fn(),
    inspectSource: vi.fn(),
    mlHistory: vi.fn(),
    mlReport: vi.fn(),
    startMlTraining: vi.fn(),
    cancel: vi.fn(),
  },
  saveFile: vi.fn(),
}));

const scope: MlScope = {
  kind: "session",
  id: "9a9eff77-95b8-4d43-ad13-2666cbb46fd9",
};
const fingerprint = { path: "D:/ml.csv", bytes: 100, modified_nanos: null };
const source = {
  id: "table",
  alias: "Training table",
  path: fingerprint.path,
  read_options: defaultReadOptions(),
  fingerprint,
};
const catalog = [source];

function inspection(
  columns: SourceMetadata["columns"],
  path = source.path,
): SourceMetadata {
  return {
    path,
    fingerprint: { ...fingerprint, path },
    read_options: source.read_options,
    sheets: [],
    columns,
    preview: makeProfile().preview,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(native.mlCapabilities).mockResolvedValue({
    available: true,
    reason: null,
    protocol: 1,
  });
  vi.mocked(native.mlHistory).mockResolvedValue([]);
  vi.mocked(native.inspectSource).mockResolvedValue({
    path: source.path,
    fingerprint,
    read_options: source.read_options,
    sheets: [],
    columns: [
      ["x", "Int64"],
      ["class", "String"],
      ["when", "String"],
    ],
    preview: makeProfile().preview,
  });
  vi.mocked(native.startMlTraining).mockResolvedValue("job-ml");
});

function completed(request: MlRequest): MlReport {
  return {
    protocol: 1,
    summary: {
      id: "run-ml",
      started_unix_ms: 100,
      task: "classification",
      status: "succeeded",
      models: ["logistic_regression"],
    },
    request,
    fingerprints: [fingerprint],
    snapshots: [],
    sources: [{ source_id: source.id, rows: 100 }],
    joins: [],
    versions: { scikit_learn: "1.9.1" },
    error: null,
    training: {
      train_rows: 80,
      test_rows: 20,
      excluded_rows: 0,
      features: [{ name: "x", kind: "numeric" }],
      models: [
        {
          metrics: { balanced_accuracy: 0.9, f1_macro: 0.9 },
          error: null,
          warnings: [],
          diagnostic: {
            kind: "classification",
            labels: ["a", "b"],
            matrix: [
              [9, 1],
              [1, 9],
            ],
          },
        },
      ],
    },
  };
}

it("starts exactly one run on an explicit click and opens its diagnostic results", async () => {
  let finish: ((job: JobUpdate) => void) | undefined;
  const runJob = vi.fn(
    async (start: () => Promise<string>, accept: (job: JobUpdate) => void) => {
      finish = accept;
      return start();
    },
  );
  const props = { catalog, sourceStates: {}, scope, jobs: [], runJob };
  render(<MlPage {...props} />);
  const train = screen.getByRole("button", { name: "Train model" });
  expect(train).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("tab", { name: "History" }));
  await screen.findByText("Completed training runs will appear here.");
  fireEvent.click(screen.getByRole("checkbox", { name: "Training table" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "x" }));
  fireEvent.click(screen.getByRole("tab", { name: "Models" }));
  expect(
    screen.getByRole("checkbox", { name: "Logistic Regression" }),
  ).toHaveProperty("checked", false);
  fireEvent.change(screen.getByLabelText("Target column"), {
    target: { value: "class" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Logistic Regression" }),
  );
  fireEvent.change(screen.getByLabelText("Inverse regularization (C)"), {
    target: { value: "0.5" },
  });
  fireEvent.click(screen.getByRole("tab", { name: "Evaluation" }));
  expect(screen.getByLabelText("Test rows (%)")).toHaveProperty("value", "20");
  expect(native.startMlTraining).not.toHaveBeenCalled();
  expect(train).toHaveProperty("disabled", false);
  fireEvent.click(train);
  fireEvent.click(train);
  await waitFor(() => expect(native.startMlTraining).toHaveBeenCalledTimes(1));
  const [request, sentScope] = vi.mocked(native.startMlTraining).mock.calls[0];
  expect(sentScope).toEqual(scope);
  expect(request).toMatchObject({
    task: "classification",
    predictors: ["x"],
    target: "class",
    models: [{ algorithm: "logistic_regression", c: 0.5 }],
    split: { kind: "random", test_percent: 20 },
    seed: 42,
  });
  const report = completed(request);
  vi.mocked(native.mlHistory).mockResolvedValue([report.summary]);
  vi.mocked(native.mlReport).mockResolvedValue(report);
  await act(async () =>
    finish?.({
      jobId: "job-ml",
      kind: "ml_training",
      status: "succeeded",
      title: "Training models",
      stage: "complete",
      result: { report },
    }),
  );
  expect(
    screen
      .getByRole("tab", { name: "Performance" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.getByText("Balanced accuracy")).toBeTruthy();
  expect(screen.queryByRole("table", { name: "Confusion matrix" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Plots" }));
  expect(
    screen.getByRole("dialog", { name: "Logistic Regression · Plots" }),
  ).toBeTruthy();
  expect(screen.getByRole("table", { name: "Confusion matrix" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close plots" }));
  fireEvent.click(screen.getByRole("tab", { name: "History" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: /classification · logistic regression/i,
    }),
  );
  await waitFor(() =>
    expect(
      screen
        .getByRole("tab", { name: "Performance" })
        .getAttribute("aria-selected"),
    ).toBe("true"),
  );
  expect(native.startMlTraining).toHaveBeenCalledTimes(1);
});

it("shows why training is unavailable when the worker is missing", async () => {
  vi.mocked(native.mlCapabilities).mockResolvedValue({
    available: false,
    reason: "The local ML service is missing.",
    protocol: 1,
  });
  const runJob = vi.fn();
  render(
    <MlPage
      catalog={catalog}
      sourceStates={{}}
      scope={scope}
      jobs={[]}
      runJob={runJob}
    />,
  );
  expect(
    await screen.findByText("The local ML service is missing."),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Train model" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(runJob).not.toHaveBeenCalled();
});

it("explains an incompatible append and lets the user select a source and target", async () => {
  const other = {
    ...source,
    id: "other",
    alias: "Other table",
    path: "D:/other.csv",
  };
  vi.mocked(native.inspectSource).mockImplementation(async (path) => ({
    path,
    fingerprint: { ...fingerprint, path },
    read_options: source.read_options,
    sheets: [],
    preview: makeProfile().preview,
    columns:
      path === source.path
        ? [
            ["x", "Int64"],
            ["class", "String"],
          ]
        : [
            ["amount", "Float64"],
            ["category", "String"],
          ],
  }));
  const runJob = vi.fn();
  render(
    <MlPage
      catalog={[source, other]}
      sourceStates={{}}
      scope={scope}
      jobs={[]}
      runJob={runJob}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Select all sources" }));
  await screen.findAllByText(
    /The selected sources share no compatible columns/,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Models" }));
  const target = screen.getByLabelText("Target column");
  expect(target).toHaveProperty("disabled", true);
  expect(
    within(target)
      .getAllByRole("option")
      .filter((option) => option.getAttribute("value")),
  ).toHaveLength(4);
  for (const option of within(target).getAllByRole("option").slice(1))
    expect(option).toHaveProperty("disabled", true);
  fireEvent.click(
    screen.getByRole("button", { name: "Choose sources in Data" }),
  );
  expect(
    screen.getByRole("tab", { name: "Data" }).getAttribute("aria-selected"),
  ).toBe("true");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("group", { name: "Catalog sources" }),
    ),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Other table" }));
  fireEvent.click(screen.getByRole("tab", { name: "Models" }));
  await screen.findByRole("option", { name: "class (String)" });
  expect(target).toHaveProperty("disabled", false);
  fireEvent.change(target, { target: { value: "class" } });
  expect(target).toHaveProperty("value", "class");
  fireEvent.click(screen.getByRole("tab", { name: "Evaluation" }));
  fireEvent.click(screen.getByRole("tab", { name: "Models" }));
  expect(target).toHaveProperty("value", "class");
  expect(native.startMlTraining).not.toHaveBeenCalled();
  expect(runJob).not.toHaveBeenCalled();
});

it("explains the empty target selector before selecting a source", async () => {
  render(
    <MlPage
      catalog={catalog}
      sourceStates={{}}
      scope={scope}
      jobs={[]}
      runJob={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Models" }));
  expect(screen.getByLabelText("Target column")).toHaveProperty(
    "disabled",
    true,
  );
  expect(
    screen.getAllByText("Select a source in Data to load its columns.").length,
  ).toBeGreaterThan(0);
  fireEvent.click(
    screen.getByRole("button", { name: "Choose sources in Data" }),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Training table" }));
  fireEvent.click(screen.getByRole("tab", { name: "Models" }));
  await screen.findByRole("option", { name: "class (String)" });
  fireEvent.change(screen.getByLabelText("Target column"), {
    target: { value: "class" },
  });
  expect(screen.getByLabelText("Target column")).toHaveProperty(
    "value",
    "class",
  );
  expect(native.startMlTraining).not.toHaveBeenCalled();
});

it("disables incompatible types and reserves target and evaluation columns", async () => {
  vi.mocked(native.inspectSource).mockResolvedValue(
    inspection([
      ["x", "Int64"],
      ["class", "String"],
      ["when", "String"],
      ["date", "Date"],
      ["nested", "List(Int64)"],
      ["enumeration", "Enum(FrozenCategories)"],
      ["empty", "Null"],
    ]),
  );
  render(
    <MlPage
      catalog={catalog}
      sourceStates={{}}
      scope={scope}
      jobs={[]}
      runJob={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Training table" }));
  expect(
    await screen.findByRole("checkbox", { name: /nested/ }),
  ).toHaveProperty("disabled", true);
  expect(screen.getByRole("checkbox", { name: /empty/ })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByRole("checkbox", { name: /enumeration/ })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "x" }));

  fireEvent.click(screen.getByRole("tab", { name: "Models" }));
  const target = screen.getByLabelText("Target column");
  expect(
    within(target).getByRole("option", { name: /date \(Date\)/ }),
  ).toHaveProperty("disabled", true);
  fireEvent.change(target, { target: { value: "date" } });
  expect(target).toHaveProperty("value", "");
  fireEvent.change(target, { target: { value: "class" } });

  fireEvent.click(screen.getByRole("tab", { name: "Evaluation" }));
  fireEvent.change(screen.getByLabelText("Split strategy"), {
    target: { value: "temporal" },
  });
  const time = screen.getByLabelText("Time column");
  expect(
    within(time).getByRole("option", { name: /x \(Int64\)/ }),
  ).toHaveProperty("disabled", true);
  expect(
    within(time).getByRole("option", { name: /class \(String\)/ }),
  ).toHaveProperty("disabled", true);
  expect(
    within(time).getByRole("option", { name: /when \(String\)/ }),
  ).toHaveProperty("disabled", false);
  fireEvent.change(time, { target: { value: "when" } });

  fireEvent.click(screen.getByRole("tab", { name: "Data" }));
  expect(
    screen.getByRole("checkbox", { name: /class.*Used as the target/ }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByRole("checkbox", {
      name: /when.*Used for the evaluation split/,
    }),
  ).toHaveProperty("disabled", true);
  expect(screen.getByRole("checkbox", { name: "x" })).toHaveProperty(
    "checked",
    true,
  );

  fireEvent.click(screen.getByRole("tab", { name: "Models" }));
  expect(
    within(target).getByRole("option", {
      name: /when.*Used for the evaluation split/,
    }),
  ).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("Task"), {
    target: { value: "regression" },
  });
  expect(target).toHaveProperty("value", "");
  expect(
    within(target).getByRole("option", { name: /class \(String\)/ }),
  ).toHaveProperty("disabled", true);
  expect(
    within(target).getByRole("option", { name: /x \(Int64\)/ }),
  ).toHaveProperty("disabled", false);
  fireEvent.change(target, { target: { value: "class" } });
  expect(target).toHaveProperty("value", "");
  fireEvent.change(target, { target: { value: "x" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Ridge" }));
  fireEvent.click(screen.getByRole("tab", { name: "Data" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "class" }));
  expect(screen.getByRole("button", { name: "Train model" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(native.startMlTraining).not.toHaveBeenCalled();
});

it("keeps incompatible append columns disabled while allowing shared columns", async () => {
  const other = {
    ...source,
    id: "other",
    alias: "Other table",
    path: "D:/other.csv",
  };
  vi.mocked(native.inspectSource).mockImplementation(async (path) =>
    inspection(
      path === source.path
        ? [
            ["x", "Int64"],
            ["class", "String"],
            ["mixed", "Int64"],
            ["only_here", "String"],
            ["category", "Categorical(Categories)"],
          ]
        : [
            ["x", "Int64"],
            ["class", "String"],
            ["mixed", "String"],
            ["only_there", "Boolean"],
            ["category", "String"],
          ],
      path,
    ),
  );
  render(
    <MlPage
      catalog={[source, other]}
      sourceStates={{}}
      scope={scope}
      jobs={[]}
      runJob={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Select all sources" }));
  expect(
    await screen.findByRole("checkbox", { name: /mixed.*Types differ/ }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByRole("checkbox", { name: /only_here.*Not present/ }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByRole("checkbox", { name: /only_there.*Not present/ }),
  ).toHaveProperty("disabled", true);
  expect(screen.getByRole("checkbox", { name: "x" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(screen.getByRole("checkbox", { name: "category" })).toHaveProperty(
    "disabled",
    false,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "x" }));
  fireEvent.click(screen.getByRole("tab", { name: "Models" }));
  const target = screen.getByLabelText("Target column");
  expect(
    within(target).getByRole("option", { name: /mixed.*Types differ/ }),
  ).toHaveProperty("disabled", true);
  fireEvent.change(target, { target: { value: "class" } });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Logistic Regression" }),
  );
  expect(screen.getByRole("button", { name: "Train model" })).toHaveProperty(
    "disabled",
    false,
  );

  fireEvent.click(screen.getByRole("tab", { name: "Data" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Other table" }));
  expect(await screen.findByRole("checkbox", { name: "mixed" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(screen.getByRole("checkbox", { name: "only_here" })).toHaveProperty(
    "disabled",
    false,
  );
});

it("disables mismatched, unsupported and repeated join keys", async () => {
  const other = {
    ...source,
    id: "other",
    alias: "Other table",
    path: "D:/other.csv",
  };
  vi.mocked(native.inspectSource).mockImplementation(async (path) => {
    const columns: SourceMetadata["columns"] = [
      ["id", "Int64"],
      ["code", path === source.path ? "Categorical(Categories)" : "String"],
      ["payload", "List(Int64)"],
    ];
    if (path === source.path) columns.push(["amount", "Float64"]);
    return inspection(columns, path);
  });
  render(
    <MlPage
      catalog={[source, other]}
      sourceStates={{}}
      scope={scope}
      jobs={[]}
      runJob={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Select all sources" }));
  await screen.findByRole("checkbox", { name: "id" });
  fireEvent.change(screen.getByLabelText("Combine sources"), {
    target: { value: "join" },
  });
  const left = screen.getByLabelText("Left key 1");
  const right = screen.getByLabelText("Right key 1");
  expect(within(left).getByRole("option", { name: /payload/ })).toHaveProperty(
    "disabled",
    true,
  );
  expect(within(left).getByRole("option", { name: /amount/ })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.change(left, { target: { value: "table:id" } });
  expect(within(right).getByRole("option", { name: /code/ })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.change(right, { target: { value: "code" } });
  expect(right).toHaveProperty("value", "");
  fireEvent.change(right, { target: { value: "id" } });
  expect(within(left).getByRole("option", { name: /code/ })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add key pair" }));
  const secondLeft = screen.getByLabelText("Left key 2");
  const secondRight = screen.getByLabelText("Right key 2");
  expect(
    within(secondLeft).getByRole("option", { name: /Training table · id/ }),
  ).toHaveProperty("disabled", true);
  expect(
    within(secondRight).getByRole("option", { name: /Other table · id/ }),
  ).toHaveProperty("disabled", true);
  fireEvent.change(secondLeft, { target: { value: "table:code" } });
  fireEvent.change(secondRight, { target: { value: "code" } });
  expect(secondLeft).toHaveProperty("value", "table:code");
  expect(secondRight).toHaveProperty("value", "code");
  fireEvent.click(screen.getByRole("button", { name: "Remove key pair 1" }));
  fireEvent.change(screen.getByLabelText("Right key 1"), {
    target: { value: "" },
  });
  expect(
    within(screen.getByLabelText("Left key 1")).getByRole("option", {
      name: /Training table · id/,
    }),
  ).toHaveProperty("disabled", false);
});

it("disables split strategies without compatible columns", async () => {
  vi.mocked(native.inspectSource).mockResolvedValue(
    inspection([["x", "Int64"]]),
  );
  render(
    <MlPage
      catalog={catalog}
      sourceStates={{}}
      scope={scope}
      jobs={[]}
      runJob={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Training table" }));
  await screen.findByRole("checkbox", { name: "x" });
  fireEvent.click(screen.getByRole("tab", { name: "Evaluation" }));
  const strategies = screen.getByLabelText("Split strategy");
  expect(
    within(strategies).getByRole("option", { name: "Temporal" }),
  ).toHaveProperty("disabled", true);
  expect(
    within(strategies).getByRole("option", { name: "By group" }),
  ).toHaveProperty("disabled", false);
  fireEvent.change(strategies, { target: { value: "temporal" } });
  expect(strategies).toHaveProperty("value", "random");
});

it("excludes unavailable sources from individual and bulk selection", async () => {
  const missing = { ...source, id: "missing", alias: "Missing table" };
  const changed = { ...source, id: "changed", alias: "Changed table" };
  render(
    <MlPage
      catalog={[source, missing, changed]}
      sourceStates={{ missing: "missing", changed: "changed" }}
      scope={scope}
      jobs={[]}
      runJob={vi.fn()}
    />,
  );
  expect(
    screen.getByRole("checkbox", { name: /Missing table/ }),
  ).toHaveProperty("disabled", true);
  expect(
    screen.getByRole("checkbox", { name: /Changed table/ }),
  ).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Select all sources" }));
  await screen.findByRole("checkbox", { name: "x" });
  expect(native.inspectSource).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("checkbox", { name: /Missing table/ }),
  ).toHaveProperty("checked", false);
  expect(
    screen.getByRole("checkbox", { name: /Changed table/ }),
  ).toHaveProperty("checked", false);
});
