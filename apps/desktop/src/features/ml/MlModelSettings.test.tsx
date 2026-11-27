import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import catalog from "../../../../ml-worker/test_models.json";
import { isMlHistory, isMlReport } from "../../shared/native/decode";
import { isMlModel } from "../../shared/native/mlModels";
import type { MlModel, MlTask } from "../../shared/native/mlTypes";
import { MlModelSettings } from "./MlModelSettings";
import { modelNames, modelOptions, validModel } from "./mlSettings";

function Setup({
  task,
  onChange,
}: {
  task: MlTask;
  onChange: (models: MlModel[]) => void;
}) {
  const [models, setModels] = useState<MlModel[]>([]);
  return (
    <MlModelSettings
      task={task}
      onTask={() => undefined}
      columns={[]}
      target=""
      splitColumn=""
      onTarget={() => undefined}
      models={models}
      onModels={(next) => {
        setModels(next);
        onChange(next);
      }}
      columnsMessage="Choose sources."
      onChooseSources={() => undefined}
    />
  );
}

it.each(["classification", "regression", "clustering"] as const)(
  "exposes and decodes the complete %s catalog",
  (task) => {
    expect(modelOptions[task]).toEqual(catalog[task]);
    const onChange = vi.fn();
    render(<Setup task={task} onChange={onChange} />);
    for (const model of modelOptions[task]) {
      expect(validModel(model)).toBe(true);
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: modelNames[model.algorithm],
        }),
      );
      expect(
        screen.getByRole("group", {
          name: `${modelNames[model.algorithm]} options`,
        }),
      ).toBeTruthy();
    }
    expect(onChange).toHaveBeenLastCalledWith(modelOptions[task]);
    const summary = {
      id: "run",
      started_unix_ms: 0,
      task,
      status: "failed",
      models: modelOptions[task].map(({ algorithm }) => algorithm),
    };
    const report = {
      protocol: 1,
      summary,
      request: {
        sources: [],
        combine: { kind: "append" },
        task,
        predictors: ["x"],
        target: task === "clustering" ? null : "y",
        split: { kind: "random", test_percent: 20 },
        seed: 42,
        models: modelOptions[task],
      },
      fingerprints: [],
      snapshots: [],
      sources: [],
      joins: [],
      versions: {},
      training: null,
      error: "Failed before fitting",
    };
    expect(isMlHistory([summary])).toBe(true);
    expect(isMlReport(report)).toBe(true);
    expect(isMlHistory([{ ...summary, models: ["unknown"] }])).toBe(false);
  },
);

it.each([
  ["regression", "lasso", "Maximum iterations", "2000", "max_iter", 2000],
  ["regression", "elastic_net", "L1 ratio", "0.25", "l1_ratio", 0.25],
  [
    "classification",
    "decision_tree",
    "Minimum samples per leaf",
    "4",
    "min_samples_leaf",
    4,
  ],
  ["classification", "extra_trees", "Trees", "50", "trees", 50],
  [
    "classification",
    "gradient_boosting",
    "Learning rate",
    "0.05",
    "learning_rate",
    0.05,
  ],
  [
    "classification",
    "k_nearest_neighbors",
    "Neighbor weights",
    "distance",
    "weights",
    "distance",
  ],
  ["regression", "svm_regressor", "Epsilon tolerance", "0.2", "epsilon", 0.2],
  [
    "classification",
    "gaussian_naive_bayes",
    "Variance smoothing",
    "0.000001",
    "var_smoothing",
    0.000001,
  ],
  ["clustering", "mini_batch_k_means", "Batch size", "128", "batch_size", 128],
  [
    "clustering",
    "bisecting_k_means",
    "Bisection strategy",
    "largest_cluster",
    "strategy",
    "largest_cluster",
  ],
  ["clustering", "mean_shift", "Bandwidth", "0.25", "bandwidth", 0.25],
] as const)(
  "updates %s / %s options",
  (task, algorithm, label, value, key, expected) => {
    const onChange = vi.fn();
    render(<Setup task={task} onChange={onChange} />);
    const original = modelOptions[task].find(
      (model) => model.algorithm === algorithm,
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: modelNames[algorithm],
      }),
    );
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(onChange).toHaveBeenLastCalledWith([
      { ...original, [key]: expected },
    ]);
  },
);

it("shows kernel-specific SVM options and retains their values", () => {
  const onChange = vi.fn();
  render(<Setup task="classification" onChange={onChange} />);
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Support Vector Classifier" }),
  );
  const options = within(
    screen.getByRole("group", { name: "Support Vector Classifier options" }),
  );
  expect(options.queryByLabelText("Polynomial degree")).toBeNull();
  fireEvent.change(options.getByLabelText("Kernel"), {
    target: { value: "poly" },
  });
  fireEvent.change(options.getByLabelText("Polynomial degree"), {
    target: { value: "4" },
  });
  fireEvent.change(options.getByLabelText("Kernel coefficient (gamma)"), {
    target: { value: "auto" },
  });
  fireEvent.change(options.getByLabelText("Kernel"), {
    target: { value: "linear" },
  });
  expect(options.queryByLabelText("Kernel coefficient (gamma)")).toBeNull();
  expect(onChange).toHaveBeenLastCalledWith([
    {
      algorithm: "svm_classifier",
      c: 1,
      kernel: "linear",
      gamma: "auto",
      degree: 4,
    },
  ]);
});

it("toggles the linear regression intercept and marks invalid numeric values", () => {
  const onChange = vi.fn();
  render(<Setup task="regression" onChange={onChange} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Linear Regression" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Fit intercept" }));
  expect(onChange).toHaveBeenLastCalledWith([
    { algorithm: "linear_regression", fit_intercept: false },
  ]);
  fireEvent.click(
    screen.getByRole("checkbox", { name: "K-Nearest Neighbors" }),
  );
  fireEvent.change(screen.getByLabelText("Neighbors"), {
    target: { value: "2.5" },
  });
  expect(screen.getByLabelText("Neighbors").getAttribute("aria-invalid")).toBe(
    "true",
  );
  const selected = onChange.mock.lastCall?.[0] as MlModel[];
  expect(selected.every(validModel)).toBe(false);
});

it("rejects malformed parameters rather than accepting unsupported model configurations", () => {
  const invalid = [
    { algorithm: "linear_regression", fit_intercept: "true" },
    { algorithm: "elastic_net", alpha: 1, l1_ratio: 0, max_iter: 1000 },
    {
      algorithm: "gradient_boosting",
      estimators: 100,
      depth: 3,
      learning_rate: 0,
      subsample: 1,
    },
    {
      algorithm: "k_nearest_neighbors",
      neighbors: 5,
      weights: "invalid",
      p: 2,
    },
    {
      algorithm: "svm_classifier",
      c: 1,
      kernel: "invalid",
      gamma: "scale",
      degree: 3,
    },
    {
      algorithm: "mean_shift",
      bandwidth: Infinity,
      bin_seeding: true,
      max_iter: 300,
    },
    {
      algorithm: "bisecting_k_means",
      clusters: 3,
      strategy: "invalid",
      max_iter: 300,
    },
    {
      algorithm: "mini_batch_k_means",
      clusters: 3,
      batch_size: 1,
      max_iter: 100,
    },
    { algorithm: "gaussian_naive_bayes", var_smoothing: NaN },
  ];
  for (const value of invalid) expect(isMlModel(value)).toBe(false);
});
