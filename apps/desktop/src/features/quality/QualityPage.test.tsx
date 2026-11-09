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
import { QualityPage } from "./QualityPage";
import { chooseFile, native, saveFile } from "../../shared/native/commands";
import {
  makeQualityContract,
  makeQualityRun,
  makeQualitySource,
} from "../../test/quality";
import { deferred, makeJob } from "../../test/fixtures";
import type { Contract } from "../../shared/native/types";
import { QualityEvidence } from "./QualityPreview";

vi.mock("../../shared/native/commands", () => ({
  chooseFile: vi.fn(),
  saveFile: vi.fn(),
  native: {
    inspectSource: vi.fn(),
    readContract: vi.fn(),
    discoverQualityContracts: vi.fn(),
    writeContract: vi.fn(),
  },
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(native.inspectSource).mockImplementation(async (path) =>
    makeQualitySource(path),
  );
  vi.mocked(native.writeContract).mockResolvedValue();
  vi.mocked(native.discoverQualityContracts).mockResolvedValue([]);
});
function setup(
  overrides: Partial<ComponentProps<typeof QualityPage>> = {},
  initial = makeQualityContract(),
) {
  const onRun = vi.fn(),
    onError = vi.fn(),
    onCancel = vi.fn();
  function Harness() {
    const [contract, setContract] = useState(initial),
      [path, setPath] = useState(overrides.path ?? "D:/contract.yaml"),
      [dataPath, setDataPath] = useState(overrides.dataPath ?? "D:/sales.csv");
    return (
      <>
        <QualityPage
          contract={contract}
          onChange={setContract}
          path={path}
          onPath={setPath}
          dataPath={dataPath}
          onChooseData={() => setDataPath("D:/other.csv")}
          datasetPicker={<span>Catalog picker</span>}
          onRun={onRun}
          onError={onError}
          onCancel={onCancel}
          lastRun={null}
          {...overrides}
        />
        <output aria-label="Current contract">
          {JSON.stringify(contract)}
        </output>
      </>
    );
  }
  render(<Harness />);
  return {
    onRun,
    onError,
    onCancel,
    contract: () =>
      JSON.parse(
        screen.getByLabelText("Current contract").textContent || "null",
      ) as Contract,
  };
}
const details = () =>
  within(screen.getByRole("region", { name: "Selected check" }));
const controls = () =>
  within(screen.getByRole("region", { name: "Column checks" }));

it("imports root-folder YAML contracts from the catalog selector without a file dialog", async () => {
  const imported = {
    schema: { amount: "Float64" },
    rules: [{ type: "not_null" as const, column: "amount" }],
  };
  vi.mocked(native.discoverQualityContracts).mockResolvedValue([
    "D:/project/checks.yaml",
    "D:/project/contracts/orders.yml",
  ]);
  vi.mocked(native.readContract).mockResolvedValue(imported);
  const { contract } = setup({ contractRoot: "D:/project" });
  await screen.findByRole("option", { name: "orders.yml" });
  fireEvent.change(screen.getByLabelText("Catalog contract"), {
    target: { value: "D:/project/contracts/orders.yml" },
  });
  await waitFor(() => expect(contract()).toEqual(imported));
  expect(native.readContract).toHaveBeenCalledWith(
    "D:/project/contracts/orders.yml",
  );
  expect(chooseFile).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh quality contracts" }),
  );
  await waitFor(() =>
    expect(native.discoverQualityContracts).toHaveBeenCalledTimes(2),
  );
});

it("retains current checks when a selected catalog contract cannot be imported", async () => {
  vi.mocked(native.discoverQualityContracts).mockResolvedValue([
    "D:/project/checks.yaml",
  ]);
  vi.mocked(native.readContract).mockRejectedValue(
    new Error("Invalid contract YAML"),
  );
  const { contract, onError } = setup({ contractRoot: "D:/project" });
  await screen.findByRole("option", { name: "checks.yaml" });
  fireEvent.change(screen.getByLabelText("Catalog contract"), {
    target: { value: "D:/project/checks.yaml" },
  });
  await waitFor(() => expect(onError).toHaveBeenCalled());
  expect(contract()).toEqual(makeQualityContract());
});

it("loads a bounded source preview and connects columns, checks and row evidence", async () => {
  setup({ lastRun: makeQualityRun() });
  await screen.findByRole("table", { name: "Source preview" });
  const sidebar = within(
    screen.getByRole("complementary", { name: "Dataset and columns" }),
  );
  fireEvent.click(sidebar.getByRole("button", { name: "customer_id String" }));
  const check = controls().getByRole("button", {
    name: /Value is present customer_id 1 violations/,
  });
  fireEvent.click(check);
  const examples = details().getByRole("table", { name: "Violation examples" });
  expect(within(examples).getByText("2")).toBeTruthy();
  expect(within(examples).getByText("1002")).toBeTruthy();
  expect(details().getByText(/Bounded examples/)).toBeTruthy();
  expect(screen.getByText(/First 3 rows · Not a full-data count/)).toBeTruthy();
});

it("adds a column-specific check and supports edit, removal, undo and redo", async () => {
  const { contract } = setup();
  await screen.findByRole("table", { name: "Source preview" });
  fireEvent.click(
    within(
      screen.getByRole("complementary", { name: "Dataset and columns" }),
    ).getByRole("button", { name: "amount Float64" }),
  );
  fireEvent.change(screen.getByLabelText("New check"), {
    target: { value: "max_value" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add check" }));
  expect(contract().rules[2]).toEqual({
    type: "max_value",
    column: "amount",
    value: 0,
  });
  fireEvent.change(details().getByLabelText("Value"), {
    target: { value: "100" },
  });
  expect(contract().rules[2]).toEqual({
    type: "max_value",
    column: "amount",
    value: 100,
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Remove selected check" }),
  );
  expect(contract().rules).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Undo contract change" }));
  expect(contract().rules).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Redo contract change" }));
  expect(contract().rules).toHaveLength(2);
});

it("saves before launching with the newly chosen path and exact contract snapshot", async () => {
  const { onRun } = setup({ path: "" });
  vi.mocked(saveFile).mockResolvedValue("D:/new-contract.yaml");
  fireEvent.change(screen.getByLabelText("On violations"), {
    target: { value: "report" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save & validate" }));
  await waitFor(() => expect(onRun).toHaveBeenCalledOnce());
  expect(onRun).toHaveBeenCalledWith(
    expect.objectContaining({
      path: "D:/new-contract.yaml",
      dataPath: "D:/sales.csv",
      strict: false,
      contract: makeQualityContract(),
      rowLimit: null,
    }),
  );
  expect(native.writeContract).toHaveBeenCalledWith(
    "D:/new-contract.yaml",
    makeQualityContract(),
  );
  expect(
    vi.mocked(native.writeContract).mock.invocationCallOrder[0],
  ).toBeLessThan(onRun.mock.invocationCallOrder[0]);
});

it("keeps edits and the report if saving fails, and does not validate", async () => {
  const { onRun, onError } = setup({ lastRun: makeQualityRun() });
  vi.mocked(native.writeContract).mockRejectedValue(new Error("Disk is full"));
  fireEvent.click(screen.getByRole("button", { name: "Save & validate" }));
  await waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(onRun).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Last report" }));
  expect(screen.getByText("Contract violations")).toBeTruthy();
});

it("does not run an obsolete snapshot when a rule changes during the save", async () => {
  const write = deferred<void>();
  vi.mocked(native.writeContract).mockReturnValue(write.promise);
  const { onRun, onError, contract } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Save & validate" }));
  fireEvent.change(details().getByLabelText("Column"), {
    target: { value: "order_id" },
  });
  await act(async () => write.resolve());
  expect(onRun).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining("changed while saving"),
    }),
  );
  expect(contract().rules[0]).toEqual({ type: "not_null", column: "order_id" });
});

it("marks edited reports stale and does not attach old results to a changed check", () => {
  setup({ lastRun: makeQualityRun() });
  fireEvent.change(details().getByLabelText("Column"), {
    target: { value: "order_id" },
  });
  expect(screen.getByText(/Previous dataset or settings/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Evidence" }));
  expect(details().getByText(/no matching result/)).toBeTruthy();
  expect(controls().queryByText("1 violations")).toBeNull();
});

it("keeps a report from the previous dataset accessible without attaching its findings", async () => {
  setup({ lastRun: makeQualityRun() });
  await screen.findByRole("table", { name: "Source preview" });
  fireEvent.click(screen.getByRole("button", { name: "Change dataset" }));
  await waitFor(() =>
    expect(native.inspectSource).toHaveBeenLastCalledWith(
      "D:/other.csv",
      expect.anything(),
      expect.any(AbortSignal),
    ),
  );
  expect(screen.getByText(/Previous dataset or settings/)).toBeTruthy();
  expect(controls().queryByText("1 violations")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Last report" }));
  expect(screen.getByText(/Dataset: D:\/sales.csv/)).toBeTruthy();
});

it("edits expected types without overwriting duplicate columns", () => {
  const { contract } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Expected schema" }));
  const editor = within(
    screen.getByRole("region", { name: "Expected schema editor" }),
  );
  fireEvent.change(editor.getByLabelText("Column"), {
    target: { value: "order_id" },
  });
  fireEvent.click(editor.getByRole("button", { name: "Add expected column" }));
  expect(editor.getByRole("alert").textContent).toMatch(/already exists/);
  expect(contract().schema.order_id).toBe("int64");
  fireEvent.change(editor.getByLabelText("Expected type for order_id"), {
    target: { value: "string" },
  });
  expect(contract().schema.order_id).toBe("string");
});

it("prevents an empty contract and invalid missing-ratio bounds from running", () => {
  const { contract } = setup({}, { schema: {}, rules: [] });
  expect(
    (
      screen.getByRole("button", {
        name: "Save & validate",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("New check"), {
    target: { value: "null_ratio_max" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add check" }));
  fireEvent.change(details().getByLabelText("Column"), {
    target: { value: "amount" },
  });
  fireEvent.change(details().getByLabelText("Value"), {
    target: { value: "2" },
  });
  expect(
    (
      screen.getByRole("button", {
        name: "Save & validate",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.change(details().getByLabelText("Value"), {
    target: { value: "0.1" },
  });
  expect(contract().rules[0]).toEqual({
    type: "null_ratio_max",
    column: "amount",
    value: 0.1,
  });
  expect(
    (
      screen.getByRole("button", {
        name: "Save & validate",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});

it("imports and retains typed allowed values and advanced JSON", async () => {
  const imported: Contract = {
    schema: {},
    rules: [
      {
        type: "allowed_set",
        column: "amount",
        values: [0, true, null, { key: "value" }],
      },
    ],
  };
  vi.mocked(chooseFile).mockResolvedValue("D:/imported.yaml");
  vi.mocked(native.readContract).mockResolvedValue(imported);
  const { contract } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(contract()).toEqual(imported));
  fireEvent.click(
    screen.getByRole("button", { name: "Advanced contract JSON" }),
  );
  expect(
    screen.getByRole("textbox", { name: "Complete contract JSON" }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Checks" }));
  expect(contract()).toEqual(imported);
});

it("cancels the active native job and never exposes cancellation for an old terminal job", () => {
  const onCancel = vi.fn();
  const { unmount } = render(
    <QualityPage
      contract={makeQualityContract()}
      onChange={vi.fn()}
      path="D:/contract.yaml"
      onPath={vi.fn()}
      dataPath=""
      onChooseData={vi.fn()}
      datasetPicker={null}
      onRun={vi.fn()}
      lastRun={null}
      onError={vi.fn()}
      job={makeJob("active", "running")}
      onCancel={onCancel}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel validation" }));
  expect(onCancel).toHaveBeenCalledWith("active");
  unmount();
  setup({ busy: true, job: makeJob("old", "succeeded") });
  expect(
    screen.queryByRole("button", { name: "Cancel validation" }),
  ).toBeNull();
});

it("opens wide evidence at the failing column and preserves original row numbering", () => {
  render(
    <QualityEvidence
      result={{
        rule: "not_null",
        column: "last_column",
        passed: false,
        violation_count: 42,
        details: "Missing values",
        examples: [{ row_index: 150, values: ["a", "b", "c", "d", "null"] }],
      }}
      headers={["a", "b", "c", "d", "last_column"]}
    />,
  );
  expect(
    screen.getByRole("columnheader", { name: "last_column" }),
  ).toBeTruthy();
  expect(screen.getByRole("cell", { name: "151" })).toBeTruthy();
  expect(screen.getByText("Failed · 42 violations")).toBeTruthy();
});
