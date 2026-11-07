import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  defaultReadOptions,
  type CatalogEntry,
} from "../../shared/native/types";
import { makeComparison } from "../../test/comparison";
import {
  deferred,
  makeJob,
  makeProfile,
  makeProject,
  makeRun,
} from "../../test/fixtures";
import { ComparisonPage } from "./ComparisonPage";

function props() {
  const report = makeComparison();
  const catalog: CatalogEntry[] = [
    {
      id: "reference",
      alias: "Reference data",
      path: "D:/reference.csv",
      read_options: defaultReadOptions(),
      fingerprint: null,
    },
    {
      id: "current",
      alias: "Current data",
      path: "D:/current.csv",
      read_options: defaultReadOptions(),
      fingerprint: null,
    },
  ];
  return {
    catalog,
    project: null,
    projectPath: "",
    sourceStates: {},
    report,
    busy: false,
    job: undefined,
    error: null,
    onRun: vi.fn(),
    onCancel: vi.fn(),
    onChooseFile: vi
      .fn<(side: string) => Promise<string | null>>()
      .mockResolvedValue(null),
  };
}

it("keeps sources, summary, columns, schema and evidence visible in the empty onepager", () => {
  render(<ComparisonPage {...props()} report={null} />);
  for (const name of [
    "Comparison sources",
    "Comparison summary",
    "Compared columns",
    "Schema comparison",
    "Column evidence",
  ])
    expect(screen.getByRole("region", { name })).toBeTruthy();
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: "Run comparison",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it("links schema and column selection to exact metrics and sampled evidence", () => {
  render(<ComparisonPage {...props()} />);
  expect(
    screen.getByRole("img", { name: "Sample histogram for amount" }),
  ).toBeTruthy();
  expect(screen.getByText("Mean · exact")).toBeTruthy();
  expect(screen.getByText("Distinct values · sample")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Inspect schema change for region" }),
  );
  expect(
    within(screen.getByRole("region", { name: "Column evidence" })).getByRole(
      "heading",
      { name: "region" },
    ),
  ).toBeTruthy();
  expect(screen.getByText(/exists in only one version/)).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /status.*Sample differs/ }),
  );
  expect(
    screen.getByRole("img", { name: "Sample category frequencies for status" }),
  ).toBeTruthy();
  expect(screen.getByText("Other", { exact: true })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Next sample categories" }),
  );
  expect(screen.getByText("Other (remaining categories)")).toBeTruthy();
});

it("preserves report provenance when swapping versions and runs the explicit selection", () => {
  const current = props();
  render(<ComparisonPage {...current} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Swap reference and current" }),
  );
  expect(
    screen.getByText("Previous comparison · run again to update"),
  ).toBeTruthy();
  expect(
    screen.getByText("Last compared: reference.csv → current.csv"),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Compare again" }));
  expect(current.onRun).toHaveBeenCalledWith(
    current.report.right_source,
    current.report.left_source,
  );
});

it("retains report data on a file dialog error and supports independent per-source read options", async () => {
  const current = props();
  current.onChooseFile.mockRejectedValueOnce(
    new Error("File dialog unavailable"),
  );
  render(<ComparisonPage {...current} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose current file" }));
  await screen.findByRole("alert");
  expect(screen.getByText("File dialog unavailable")).toBeTruthy();
  expect(
    screen.getByRole("img", { name: "Sample histogram for amount" }),
  ).toBeTruthy();
  const fields = screen.getByRole("group", {
    name: "Reference read options",
    hidden: true,
  });
  fireEvent.change(within(fields).getByLabelText("CSV/TSV separator"), {
    target: { value: ";" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Compare again" }));
  expect(current.onRun).toHaveBeenCalledWith(
    {
      ...current.report.left_source,
      read_options: { ...defaultReadOptions(), separator: ";" },
    },
    current.report.right_source,
  );
});

it("blocks changed catalog sources and supports only saved profiles with retained samples", () => {
  const current = props();
  const project = makeProject();
  project.history = [
    {
      run: { ...makeRun(), run_id: "with-sample" },
      profile: makeProfile(),
      sample_file: "runs/sample.parquet",
      sources: [],
    },
    {
      run: { ...makeRun(), run_id: "without-sample" },
      profile: makeProfile(),
      sample_file: null,
      sources: [],
    },
  ];
  const { rerender } = render(
    <ComparisonPage
      {...current}
      project={project}
      projectPath="D:/project"
      sourceStates={{ reference: "changed" }}
    />,
  );
  expect(
    (screen.getByRole("button", { name: "Compare again" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  rerender(
    <ComparisonPage {...current} project={project} projectPath="D:/project" />,
  );
  fireEvent.change(screen.getByLabelText("Reference dataset"), {
    target: { value: "run:with-sample" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Compare again" }));
  expect(current.onRun).toHaveBeenCalledWith(
    { kind: "saved_run", project: "D:/project", run_id: "with-sample" },
    current.report.right_source,
  );
  expect(screen.queryByRole("option", { name: /without-sample/ })).toBeNull();
});

it("waits for file selection and exposes cancellation only for an active job", async () => {
  const current = props();
  const selection = deferred<string | null>();
  current.onChooseFile.mockReturnValueOnce(selection.promise);
  const { rerender } = render(<ComparisonPage {...current} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose current file" }));
  expect(
    (screen.getByRole("button", { name: "Compare again" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  await act(async () => selection.resolve("D:/new.csv"));
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "Compare again",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  rerender(
    <ComparisonPage
      {...current}
      busy
      job={{ ...makeJob("comparison-job", "running"), kind: "comparison" }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel comparison" }));
  expect(current.onCancel).toHaveBeenCalledWith("comparison-job");
  rerender(
    <ComparisonPage
      {...current}
      busy
      job={{ ...makeJob("comparison-job", "failed"), kind: "comparison" }}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "Cancel comparison" }),
  ).toBeNull();
});
