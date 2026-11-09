import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { DistributionCard, RelationshipsCard } from "./EdaPlotCards";
import { ConfiguredChart } from "./ConfiguredChart";
import { initialChartConfig } from "./chartConfig";
import { asPlotDataset } from "./exploration";
import { makeEdaProfile } from "../../test/edaProfile";
import { makeScatter, deferred } from "../../test/fixtures";
import { native } from "../../shared/native/commands";
import { defaultOptions, defaultReadOptions } from "../../shared/native/types";

vi.mock("../../shared/native/commands", () => ({
  native: {
    plotChart: vi.fn(),
    plotRelationship: vi.fn(),
    plotDensity: vi.fn(),
    subscribe: vi.fn(),
    getJob: vi.fn(),
    cancel: vi.fn(),
    close: vi.fn(),
  },
}));
const dataset = asPlotDataset(
  makeEdaProfile(),
  "Current selection",
  "selection",
);
const context = {
  sources: [
    {
      id: "selection",
      alias: "Current selection",
      path: "D:/temporary/selection.parquet",
      fingerprint: null,
      read_options: defaultReadOptions(),
    },
  ],
  options: defaultOptions(),
};
let nextId = 0;
beforeEach(() => {
  vi.resetAllMocks();
  nextId = 0;
  vi.mocked(native.subscribe).mockResolvedValue(vi.fn());
  vi.mocked(native.cancel).mockResolvedValue();
  vi.mocked(native.close).mockResolvedValue();
  vi.mocked(native.plotChart).mockImplementation(
    async () => `chart-${++nextId}`,
  );
  vi.mocked(native.getJob).mockImplementation(async (jobId) => ({
    jobId,
    kind: "plot_chart",
    title: "Chart",
    stage: "succeeded",
    status: "succeeded",
    result: makeScatter("full"),
  }));
});
function distribution() {
  return render(
    <DistributionCard
      datasets={[dataset]}
      coverage="full"
      scatter={{ status: "idle" }}
      onScatter={vi.fn()}
      chartContext={context}
    />,
  );
}

it("opens a modal popup, contains keyboard focus and cancels draft edits", () => {
  const { container } = distribution();
  const open = screen.getByRole("button", {
    name: "Configure distributions chart",
  });
  open.focus();
  fireEvent.click(open);
  const dialog = screen.getByRole("dialog", { name: "Configure chart" });
  expect(container.contains(dialog)).toBe(false);
  expect(container.inert).toBe(true);
  const close = within(dialog).getByRole("button", {
    name: "Close chart configuration",
  });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(
    within(dialog).getByRole("button", { name: "Apply chart" }),
  );
  fireEvent.change(within(dialog).getByLabelText("Chart type"), {
    target: { value: "Line plot" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add series" }));
  expect(within(dialog).getByLabelText("Series 2 Y")).toBeTruthy();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(container.inert).toBe(false);
  expect(document.activeElement).toBe(open);
  expect(screen.getByLabelText("Distribution view")).toBeTruthy();
  expect(native.plotChart).not.toHaveBeenCalled();
});

it("applies multiple Y series sharing X with All coverage and the current selection source", async () => {
  distribution();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure distributions chart" }),
  );
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Chart type"), {
    target: { value: "Line plot" },
  });
  fireEvent.change(within(dialog).getByLabelText("Chart aggregation"), {
    target: { value: "mean" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add series" }));
  fireEvent.change(within(dialog).getByLabelText("Series 2 Y"), {
    target: { value: "profit" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply chart" }));
  await waitFor(() => expect(native.plotChart).toHaveBeenCalledTimes(1));
  expect(native.plotChart).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "line",
      coverage: "full",
      aggregation: "mean",
      sources: context.sources,
      series: [
        { label: "quantity", x: "revenue", y: "quantity", size: null },
        { label: "profit", x: "revenue", y: "profit", size: null },
      ],
    }),
  );
  expect(
    await screen.findByRole("img", {
      name: "Line plot · quantity, profit · All",
    }),
  ).toBeTruthy();
  expect(screen.queryByLabelText("Distribution view")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure distributions chart" }),
  );
  expect(screen.getByLabelText("Series 2 Y")).toHaveProperty("value", "profit");
  fireEvent.click(screen.getByLabelText("Show series 1"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
});

it("supports independent X/Y pairs and leaves hidden series out of the request", async () => {
  distribution();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure distributions chart" }),
  );
  const dialog = screen.getByRole("dialog");
  fireEvent.change(screen.getByLabelText("Chart type"), {
    target: { value: "Scatter plot" },
  });
  fireEvent.click(screen.getByLabelText("Shared X"));
  fireEvent.click(screen.getByRole("button", { name: "Add series" }));
  fireEvent.change(screen.getByLabelText("Series 2 X"), {
    target: { value: "tax" },
  });
  fireEvent.change(screen.getByLabelText("Series 2 Y"), {
    target: { value: "profit" },
  });
  fireEvent.click(screen.getByLabelText("Show series 1"));
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply chart" }));
  await waitFor(() => expect(native.plotChart).toHaveBeenCalled());
  expect(vi.mocked(native.plotChart).mock.calls[0][0].series).toEqual([
    { label: "profit", x: "tax", y: "profit", size: null },
  ]);
});

it("compares selected distribution columns and restores quick controls when reset", () => {
  distribution();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure distributions chart" }),
  );
  const dialog = screen.getByRole("dialog");
  fireEvent.change(screen.getByLabelText("Search chart columns"), {
    target: { value: "profit" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Select matching" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply chart" }));
  expect(screen.getByText("Current selection · profit")).toBeTruthy();
  expect(screen.queryByText("Current selection · revenue")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reset chart" }));
  expect(screen.getByLabelText("Distribution column")).toBeTruthy();
});

it("selects multivariate columns and draws a four-feature pairplot from aligned samples", () => {
  const { container } = render(
    <RelationshipsCard
      datasets={[dataset]}
      coverage="sample"
      density={{ status: "idle" }}
      onDensity={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Configure relationships chart" }),
  );
  fireEvent.change(screen.getByLabelText("Chart type"), {
    target: { value: "Pairplot" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply chart" }));
  expect(container.querySelectorAll(".scatter-matrix svg").length).toBe(16);
  expect(screen.getByRole("button", { name: "Reset chart" })).toBeTruthy();
  expect(container.textContent).toContain("revenue, quantity, discount, tax");
});

it("keeps exact per-column missing counts when comparing several configured columns", () => {
  const input = {
    ...dataset,
    exact_columns: dataset.exact_columns.map((column) =>
      column.name === "profit" ? { ...column, null_count: 600 } : column,
    ),
  };
  render(
    <DistributionCard
      datasets={[input]}
      coverage="sample"
      scatter={{ status: "idle" }}
      onScatter={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Configure distributions chart" }),
  );
  fireEvent.change(screen.getByLabelText("Chart type"), {
    target: { value: "Missingness" },
  });
  fireEvent.click(screen.getByLabelText("profit"));
  fireEvent.click(screen.getByRole("button", { name: "Apply chart" }));
  expect(screen.getByText("600 missing values")).toBeTruthy();
  expect(screen.getByText("120 missing values")).toBeTruthy();
  expect(screen.getByText("EXACT NULLS")).toBeTruthy();
});

it("shows at most four series panels and cancels obsolete native jobs when paging", async () => {
  const config = initialChartConfig([dataset], "Scatter plot");
  config.layout = "panels";
  config.series = Array.from({ length: 6 }, (_, index) => ({
    ...config.series[0],
    id: index + 1,
    label: `Series ${index + 1}`,
  }));
  const { container } = render(
    <ConfiguredChart
      config={config}
      datasets={[dataset]}
      coverage="full"
      context={context}
      loading={false}
      loadingMessage="Preparing"
      onReset={vi.fn()}
    />,
  );
  await waitFor(() => expect(native.plotChart).toHaveBeenCalledTimes(4));
  expect(container.querySelectorAll(".eda-chart-panel").length).toBe(4);
  fireEvent.click(screen.getByRole("button", { name: "Next chart series" }));
  await waitFor(() => expect(native.plotChart).toHaveBeenCalledTimes(6));
  expect(container.querySelectorAll(".eda-chart-panel").length).toBe(2);
  expect(native.cancel).toHaveBeenCalled();
});

it("balances a five-column All pairplot into valid groups without losing the last features", async () => {
  vi.mocked(native.plotRelationship).mockImplementation(
    async () => `relationship-${++nextId}`,
  );
  vi.mocked(native.getJob).mockImplementation(async (jobId) => ({
    jobId,
    kind: "plot_relationship",
    title: "Pairplot",
    stage: "succeeded",
    status: "succeeded",
    result: {
      ...makeScatter("full"),
      kind: "pairplot",
      features: ["revenue", "quantity"],
    },
  }));
  const config = initialChartConfig([dataset], "Pairplot");
  config.columns = ["revenue", "quantity", "discount", "tax", "profit"];
  render(
    <ConfiguredChart
      config={config}
      datasets={[dataset]}
      coverage="full"
      context={context}
      loading={false}
      loadingMessage="Preparing"
      onReset={vi.fn()}
    />,
  );
  await waitFor(() => expect(native.plotRelationship).toHaveBeenCalledTimes(1));
  expect(native.plotRelationship).toHaveBeenLastCalledWith(
    context.sources,
    context.options,
    "pairplot",
    ["revenue", "quantity", "discount"],
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Next chart feature groups" }),
  );
  await waitFor(() => expect(native.plotRelationship).toHaveBeenCalledTimes(2));
  expect(native.plotRelationship).toHaveBeenLastCalledWith(
    context.sources,
    context.options,
    "pairplot",
    ["tax", "profit"],
  );
});

it("ignores a late chart result after a replacement and retries a start failure", async () => {
  const delayed = deferred<string>();
  vi.mocked(native.plotChart)
    .mockReturnValueOnce(delayed.promise)
    .mockRejectedValueOnce(new Error("Cannot start chart"));
  const config = initialChartConfig([dataset], "Scatter plot");
  const props = {
    datasets: [dataset],
    coverage: "full" as const,
    context,
    loading: false,
    loadingMessage: "Preparing",
    onReset: vi.fn(),
  };
  const { rerender } = render(<ConfiguredChart config={config} {...props} />);
  const changed = {
    ...config,
    series: [{ ...config.series[0], label: "New series", y: "profit" }],
  };
  rerender(<ConfiguredChart config={changed} {...props} />);
  await screen.findByRole("alert");
  await act(async () => delayed.resolve("old-chart"));
  expect(screen.getByRole("alert").textContent).toContain("Cannot start chart");
  fireEvent.click(screen.getByRole("button", { name: "Retry chart" }));
  await screen.findByRole("img", { name: "Scatter plot · New series · All" });
  expect(screen.queryByRole("alert")).toBeNull();
});
