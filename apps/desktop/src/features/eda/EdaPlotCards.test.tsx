import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DistributionCard, RelationshipsCard } from "./EdaPlotCards";
import {
  asPlotDataset,
  availableColumns,
  finiteDomain,
  scatterKey,
} from "./exploration";
import { makeScatter } from "../../test/fixtures";
import { makeEdaProfile } from "../../test/edaProfile";
import type { CatalogDataset, PlotDensity } from "../../shared/native/types";

const dataset = (id = "sales"): CatalogDataset => ({
  ...asPlotDataset(makeEdaProfile(), id),
  source_id: id,
});

it("requests Rust scatter images for selected axes and dataset pages, including full coverage", () => {
  const datasets = Array.from({ length: 7 }, (_, index) => ({
    ...dataset(`data_${index}`),
    coverage: "full" as const,
    pairplot: null,
  }));
  const onScatter = vi.fn();
  const { rerender } = render(
    <DistributionCard
      datasets={datasets}
      coverage="full"
      scatter={{ status: "idle" }}
      onScatter={onScatter}
    />,
  );
  fireEvent.change(screen.getByLabelText("Distribution view"), {
    target: { value: "Scatter plot" },
  });
  expect(onScatter).toHaveBeenLastCalledWith(
    "revenue",
    "quantity",
    datasets.slice(0, 6).map((dataset) => dataset.source_id),
  );
  const report = makeScatter("full");
  const key = scatterKey(
    "revenue",
    "quantity",
    "full",
    datasets.slice(0, 6).map((dataset) => dataset.source_id),
  );
  rerender(
    <DistributionCard
      datasets={datasets}
      coverage="full"
      scatter={{ status: "ready", key, signature: "test", report }}
      onScatter={onScatter}
    />,
  );
  expect(
    screen
      .getByRole("img", {
        name: "Full-data scatter plot of revenue and quantity",
      })
      .getAttribute("src"),
  ).toBe(`data:image/png;base64,${report.png_base64}`);
  expect(document.querySelector(".eda-expanded-plot circle")).toBeNull();
  fireEvent.change(screen.getByLabelText("Scatter Y feature"), {
    target: { value: "profit" },
  });
  expect(onScatter).toHaveBeenLastCalledWith(
    "revenue",
    "profit",
    datasets.slice(0, 6).map((dataset) => dataset.source_id),
  );
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Next distribution datasets" }),
  );
  expect(onScatter).toHaveBeenLastCalledWith("revenue", "profit", ["data_6"]);
  for (const x of ["profit", "quantity"]) {
    fireEvent.change(screen.getByLabelText("Scatter X feature"), {
      target: { value: x },
    });
    const y = (screen.getByLabelText("Scatter Y feature") as HTMLSelectElement)
      .value;
    expect(onScatter).toHaveBeenLastCalledWith(x, y, ["data_6"]);
  }
});

it("renders every sample distribution and relationship view with finite SVG coordinates", () => {
  const data = dataset();
  data.columns[0].value_counts = [
    { value: "One", count: 100 },
    { value: "Two", count: 50 },
  ];
  const { container } = render(
    <div className="eda-workspace">
      <DistributionCard
        datasets={[data]}
        coverage="sample"
        scatter={{ status: "idle" }}
        onScatter={vi.fn()}
      />
      <RelationshipsCard
        datasets={[data]}
        coverage="sample"
        density={{ status: "idle" }}
        onDensity={vi.fn()}
      />
    </div>,
  );
  const distributions = screen.getByLabelText(
    "Distribution view",
  ) as HTMLSelectElement;
  for (const option of Array.from(distributions.options)) {
    fireEvent.change(distributions, { target: { value: option.value } });
    if (option.value === "Scatter plot") {
      expect(
        screen.getByRole("button", { name: "Build scatter plot" }),
      ).toBeTruthy();
      continue;
    }
    expect(
      within(screen.getByRole("region", { name: "Distributions" })).getByRole(
        "img",
      ),
    ).toBeTruthy();
    expect(container.innerHTML).not.toMatch(/(?:NaN|Infinity)/);
  }
  const relationships = screen.getByLabelText(
    "Relationship view",
  ) as HTMLSelectElement;
  for (const option of Array.from(relationships.options)) {
    fireEvent.change(relationships, { target: { value: option.value } });
    expect(
      within(
        screen.getByRole("region", { name: "Relationships" }),
      ).getAllByRole("img").length,
    ).toBeGreaterThan(0);
    expect(container.innerHTML).not.toMatch(/(?:NaN|Infinity)/);
  }
});

it("prefers common features, pages every dataset and retains percentage scaling on the final comparison page", () => {
  const datasets = Array.from({ length: 7 }, (_, index) =>
    dataset(`data_${index}`),
  );
  expect(
    availableColumns(datasets, (value) =>
      value.columns.map((column) => column.name),
    )[0],
  ).toBe("revenue");
  render(
    <DistributionCard
      datasets={datasets}
      coverage="sample"
      scatter={{ status: "idle" }}
      onScatter={vi.fn()}
    />,
  );
  const legend = screen.getByLabelText("Plot datasets");
  expect(within(legend).queryByText("data_6")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Next distribution datasets" }),
  );
  expect(within(legend).getByText("data_6")).toBeTruthy();
  expect(screen.getByText("% of finite sample")).toBeTruthy();
});

it("keeps full coverage explicit and builds full density instead of substituting sampled points", () => {
  const data = { ...dataset(), coverage: "full" as const, pairplot: null };
  const onDensity = vi.fn();
  const { rerender } = render(
    <RelationshipsCard
      datasets={[data]}
      coverage="full"
      density={{ status: "idle" }}
      onDensity={onDensity}
    />,
  );
  expect(screen.getByText("FULL DATA")).toBeTruthy();
  expect(screen.getByRole("option", { name: "Scatter plot" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Relationship view"), {
    target: { value: "Scatter density" },
  });
  expect(onDensity).toHaveBeenCalledWith("revenue", "quantity");
  const report: PlotDensity = {
    x: "revenue",
    y: "quantity",
    failures: [],
    grids: [
      {
        source_id: data.source_id,
        alias: data.alias,
        x_edges: [0, 50, 100],
        y_edges: [0, 50, 100],
        counts: [
          [10000, 20000],
          [0, 90000],
        ],
        paired_rows: 120000,
        total_rows: 120000,
      },
    ],
  };
  rerender(
    <RelationshipsCard
      datasets={[data]}
      coverage="full"
      density={{ status: "ready", report, signature: "test" }}
      onDensity={onDensity}
    />,
  );
  expect(
    screen.getByRole("img", {
      name: "Full-data density of revenue and quantity",
    }),
  ).toBeTruthy();
  expect(
    screen.getByText(/120,000 full-data pairs/, { selector: "p" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Build full density" }),
  ).toBeNull();
});

it("handles empty, constant and missing paired features without inventing observations", () => {
  expect(finiteDomain([])).toEqual([0, 1]);
  expect(finiteDomain([0, 0])[0]).toBeLessThan(0);
  const data = dataset();
  data.pairplot = { columns: ["only"], values: [[null], [null]] };
  data.correlation = null;
  render(
    <RelationshipsCard
      datasets={[data]}
      coverage="sample"
      density={{ status: "idle" }}
      onDensity={vi.fn()}
    />,
  );
  expect(
    screen.getByText("At least two retained numeric features are needed."),
  ).toBeTruthy();
});

it("keeps every point and line view available in All mode and requests full native images", () => {
  const onRelationship = vi.fn();
  const datasets = [
    { ...dataset(), coverage: "full" as const, pairplot: null },
  ];
  render(
    <RelationshipsCard
      datasets={datasets}
      coverage="full"
      density={{ status: "idle" }}
      onDensity={vi.fn()}
      onRelationship={onRelationship}
    />,
  );
  for (const [view, kind, count] of [
    ["Scatter plot", "scatter", 2],
    ["Bubble plot", "bubble", 3],
    ["Pairplot", "pairplot", 4],
    ["Parallel coordinates", "parallel", 4],
    ["Sample sequence", "sequence", 1],
  ] as const) {
    fireEvent.change(screen.getByLabelText("Relationship view"), {
      target: { value: view },
    });
    const [actualKind, features, ids] = onRelationship.mock.calls.slice(-1)[0];
    expect(actualKind).toBe(kind);
    expect(features).toHaveLength(count);
    expect(ids).toEqual(["sales"]);
  }
});
