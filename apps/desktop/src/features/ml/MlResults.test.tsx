import { StrictMode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type {
  MlDiagnostic,
  MlModel,
  MlModelResult,
  MlReport,
  MlPlotData,
} from "../../shared/native/mlTypes";
import { isMlReport } from "../../shared/native/decode";
import { MlResults } from "./MlResults";

const classification: MlDiagnostic = {
  kind: "classification",
  labels: ["Cold", "Warm"],
  matrix: [
    [8, 2],
    [1, 9],
  ],
};

function reportFor(diagnostic: MlDiagnostic, testRows = 20): MlReport {
  const model: MlModel =
    diagnostic.kind === "classification"
      ? { algorithm: "logistic_regression", c: 1 }
      : diagnostic.kind === "regression"
        ? { algorithm: "ridge", alpha: 1 }
        : { algorithm: "k_means", clusters: 2 };
  return {
    protocol: 1,
    summary: {
      id: "run-1",
      task: diagnostic.kind,
      status: "succeeded",
      started_unix_ms: 0,
      models: [model.algorithm],
    },
    request: {
      task: diagnostic.kind,
      sources: [],
      combine: { kind: "append" },
      predictors: ["x"],
      target: diagnostic.kind === "clustering" ? null : "y",
      split: { kind: "random", test_percent: 20 },
      seed: 42,
      models: [model],
    },
    fingerprints: [],
    snapshots: [],
    sources: [],
    joins: [],
    versions: {},
    error: null,
    training: {
      train_rows: 80,
      test_rows: testRows,
      excluded_rows: 0,
      features: [],
      models: [{ metrics: {}, diagnostic, warnings: [], error: null }],
    },
  };
}

function freeze(value: unknown) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
}

function scatterData(): MlPlotData {
  return {
    features: Array.from({ length: 6 }, (_, index) => ({
      name: `feature${index + 1}`,
      values: [index, index + 1, null],
    })),
    actual: [0, 1, 1],
    predicted: [0, 0, 1],
    projection: { x: [1, 2, 3], y: [2, 1, 3], components: 2 },
    importance: {
      method: "impurity",
      features: [
        { name: "numeric__feature1", value: 0.7 },
        { name: "numeric__feature2", value: 0.3 },
      ],
    },
  };
}

it("offers paged feature scatter plots, outcomes, PCA errors, importance and original diagnostics", () => {
  const report = reportFor(classification);
  report.training!.models[0].plots = scatterData();
  freeze(report);
  const before = JSON.stringify(report),
    onExport = vi.fn();
  render(<MlResults report={report} onExport={onExport} exporting={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Plots" }));
  expect(
    screen
      .getByRole("tab", { name: "Scatter plots" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.getAllByRole("img")).toHaveLength(6);
  const first = screen.getByRole("img", {
    name: "feature1 vs. feature2, feature1 by feature2",
  });
  expect(first.querySelectorAll("circle")).toHaveLength(2);
  expect(first.querySelector("circle title")?.textContent).toContain(
    "Actual: Cold · Predicted: Cold",
  );
  fireEvent.click(screen.getByRole("button", { name: "Next scatter plots" }));
  expect(screen.getByText("7–12 of 15 scatter plots")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Scatter view"), {
    target: { value: "outcomes" },
  });
  expect(screen.getByText("1–6 of 18 scatter plots")).toBeTruthy();
  expect(
    screen.getByRole("img", {
      name: "feature1 vs. errors, feature1 by Misclassified (1 = yes)",
    }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Scatter view"), {
    target: { value: "projection" },
  });
  expect(screen.getAllByRole("img")).toHaveLength(3);
  expect(
    screen.getByRole("img", { name: /Class projection · errors/ }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Importance" }));
  expect(
    screen.getByRole("list", { name: "Feature importance" }).textContent,
  ).toContain("numeric__feature1");
  fireEvent.click(screen.getByRole("tab", { name: "Diagnostics" }));
  expect(screen.getByRole("table", { name: "Confusion matrix" })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("button", { name: "Close plots" }), {
    key: "Escape",
  });
  expect(onExport).not.toHaveBeenCalled();
  expect(JSON.stringify(report)).toBe(before);
});

it("plots regression outcomes and residuals against each numeric predictor while omitting null pairs", () => {
  const report = reportFor({
    kind: "regression",
    actual: [10, 20, 30],
    predicted: [11, 19, 33],
    residual: [-1, 1, -3],
  });
  report.training!.models[0].plots = {
    features: [{ name: "height", values: [1, null, 3] }],
    actual: [10, 20, 30],
    predicted: [11, 19, 33],
    projection: null,
    importance: null,
  };
  freeze(report);
  render(<MlResults report={report} onExport={vi.fn()} exporting={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Plots" }));
  expect(screen.getAllByRole("img")).toHaveLength(3);
  const residuals = screen.getByRole("img", {
    name: "height vs. residuals, height by Actual − predicted",
  });
  expect(residuals.querySelectorAll("circle")).toHaveLength(2);
  expect(residuals.textContent).toContain("Actual: 30 · Predicted: 33");
  expect(screen.queryByRole("tab", { name: "Importance" })).toBeNull();
});

it("shows class projections for categorical predictors and explains missing scatters in older runs", () => {
  const report = reportFor(classification);
  report.training!.models[0].plots = {
    ...scatterData(),
    features: [],
    importance: null,
  };
  const { rerender } = render(
    <MlResults report={report} onExport={vi.fn()} exporting={false} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Plots" }));
  expect(screen.getAllByRole("img")).toHaveLength(3);
  expect(
    within(screen.getByLabelText("Scatter view")).getByRole("option", {
      name: "Feature pairs",
    }),
  ).toHaveProperty("disabled", true);
  rerender(
    <MlResults
      report={reportFor(classification)}
      onExport={vi.fn()}
      exporting={false}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Close plots" }));
  fireEvent.click(screen.getByRole("button", { name: "Plots" }));
  fireEvent.click(screen.getByRole("tab", { name: "Scatter plots" }));
  expect(
    screen.getByText(/Additional scatter plots were not saved/),
  ).toBeTruthy();
});

it("decodes old reports and rejects misaligned or oversized saved scatter payloads", () => {
  const report = reportFor(classification);
  expect(isMlReport(report)).toBe(true);
  const plots = scatterData();
  report.training!.models[0].plots = plots;
  expect(isMlReport(report)).toBe(true);
  plots.features[0].values.pop();
  expect(isMlReport(report)).toBe(false);
  plots.features[0].values.push(Infinity);
  expect(isMlReport(report)).toBe(false);
  plots.features[0].values = [1, 2, 3];
  plots.predicted = new Array(151).fill(0);
  expect(isMlReport(report)).toBe(false);
});

it("opens saved plots beside export, contains focus and restores it on Escape", () => {
  const report = reportFor(classification);
  freeze(report);
  const before = JSON.stringify(report),
    onExport = vi.fn();
  const { container } = render(
    <StrictMode>
      <MlResults report={report} onExport={onExport} exporting={false} />
    </StrictMode>,
  );
  const plots = screen.getByRole("button", { name: "Plots" });
  const exportButton = screen.getByRole("button", { name: "Export model" });
  expect(plots.parentElement).toBe(exportButton.parentElement);
  expect(screen.queryByRole("table", { name: "Confusion matrix" })).toBeNull();
  plots.focus();
  fireEvent.click(plots);
  const dialog = screen.getByRole("dialog", {
    name: "Logistic Regression · Plots",
  });
  expect(container.contains(dialog)).toBe(false);
  expect(container.inert).toBe(true);
  const close = within(dialog).getByRole("button", { name: "Close plots" });
  expect(document.activeElement).toBe(close);
  const scores = within(dialog).getByRole("list", { name: "Scores by class" });
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(scores);
  fireEvent.keyDown(scores, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  const firstClass = within(scores).getAllByRole("listitem")[0];
  for (const text of ["88.9%", "80.0%", "84.2%"])
    expect(within(firstClass).getByText(text)).toBeTruthy();
  fireEvent.keyDown(close, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(container.inert).toBe(false);
  expect(document.activeElement).toBe(plots);
  expect(JSON.stringify(report)).toBe(before);
  expect(onExport).not.toHaveBeenCalled();
  fireEvent.click(exportButton);
  expect(onExport).toHaveBeenCalledExactlyOnceWith(0);
});

it("opens the selected model and keeps Plots available during export", () => {
  const report = reportFor(classification);
  const second: MlModelResult = {
    metrics: {},
    diagnostic: {
      kind: "classification",
      labels: ["One", "Two"],
      matrix: [
        [2, 0],
        [0, 2],
      ],
    },
    error: null,
    warnings: [],
  };
  report.request.models.push({
    algorithm: "random_forest",
    trees: 100,
    depth: 12,
  });
  report.training?.models.push(second);
  render(<MlResults report={report} onExport={vi.fn()} exporting />);
  const model = within(screen.getByRole("article", { name: "Random Forest" }));
  expect(model.getByRole("button", { name: "Export model" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(model.getByRole("button", { name: "Plots" }));
  const dialog = screen.getByRole("dialog", { name: "Random Forest · Plots" });
  expect(
    within(dialog).getByRole("columnheader", { name: "One" }),
  ).toBeTruthy();
  fireEvent.mouseDown(dialog);
  expect(screen.getByRole("dialog")).toBe(dialog);
  fireEvent.mouseDown(dialog.parentElement!);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each([
  [-2, -1, 0, 1, 2],
  [0, 0, 0],
  [-Number.MAX_VALUE, 0, Number.MAX_VALUE],
])(
  "shows regression plots and the saved residual distribution: %j",
  (...residual) => {
    const diagnostic: MlDiagnostic = {
      kind: "regression",
      actual: residual,
      predicted: residual.map(() => 0),
      residual,
    };
    const report = reportFor(diagnostic, 2000);
    freeze(report);
    render(<MlResults report={report} onExport={vi.fn()} exporting={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Plots" }));
    const dialog = within(
      screen.getByRole("dialog", { name: "Ridge · Plots" }),
    );
    expect(
      dialog.getByRole("img", {
        name: "Actual vs. predicted, Actual by Predicted",
      }),
    ).toBeTruthy();
    expect(
      dialog.getByRole("img", {
        name: "Residuals, Predicted by Actual − predicted",
      }),
    ).toBeTruthy();
    const bins = dialog.getByRole("list", { name: "Residual distribution" });
    const count = within(bins)
      .getAllByRole("listitem")
      .reduce(
        (sum, item) => sum + Number(item.querySelector("strong")?.textContent),
        0,
      );
    expect(count).toBe(residual.length);
    expect(
      dialog.getByText(`${residual.length} of 2,000 test rows`),
    ).toBeTruthy();
    expect(bins.textContent).not.toMatch(/NaN|Infinity/);
    for (const circle of dialog
      .getAllByRole("img")
      .flatMap((svg) => Array.from(svg.querySelectorAll("circle")))) {
      expect(Number.isFinite(Number(circle.getAttribute("cx")))).toBe(true);
      expect(Number.isFinite(Number(circle.getAttribute("cy")))).toBe(true);
    }
  },
);

it("shows sampled clustering projections and full test cluster sizes", () => {
  const diagnostic: MlDiagnostic = {
    kind: "clustering",
    x: [1, 2, 3],
    y: [0, 0, 0],
    labels: [0, 0, 1],
    components: 1,
    clusters: [
      { label: 0, count: 1200 },
      { label: 1, count: 800 },
    ],
    silhouette_rows: 1000,
  };
  const report = reportFor(diagnostic, 2000);
  freeze(report);
  render(<MlResults report={report} onExport={vi.fn()} exporting={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Plots" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(
    dialog.getByRole("img", {
      name: /Cluster projection.*Baseline \(one component\)/,
    }),
  ).toBeTruthy();
  const counts = within(dialog.getByRole("list", { name: "Cluster sizes" }));
  expect(counts.getByText("1,200")).toBeTruthy();
  expect(counts.getByText("800")).toBeTruthy();
  expect(dialog.getByText("All 2,000 test rows")).toBeTruthy();
  expect(
    dialog.getByText(/The projection shows 3 of 2,000 test rows/),
  ).toBeTruthy();
});

it("handles absent diagnostics, failed models and replacement reports", () => {
  const report = reportFor(classification);
  const { rerender, container } = render(
    <MlResults report={report} onExport={vi.fn()} exporting={false} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Plots" }));
  const next = reportFor(classification);
  next.summary.id = "run-2";
  rerender(<MlResults report={next} onExport={vi.fn()} exporting={false} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(container.inert).toBe(false);
  const noPlots = reportFor(classification);
  noPlots.training!.models[0].diagnostic = null;
  rerender(<MlResults report={noPlots} onExport={vi.fn()} exporting={false} />);
  expect(screen.getByRole("button", { name: "Plots" })).toHaveProperty(
    "disabled",
    true,
  );
  const failed = reportFor(classification);
  failed.training!.models[0].error = "Training failed";
  rerender(<MlResults report={failed} onExport={vi.fn()} exporting={false} />);
  expect(screen.queryByRole("button", { name: "Plots" })).toBeNull();
  expect(screen.getByText("Training failed")).toBeTruthy();
});
