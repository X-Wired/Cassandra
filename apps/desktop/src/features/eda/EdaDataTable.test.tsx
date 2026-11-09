import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EdaDataTable } from "./EdaDataTable";
import { native } from "../../shared/native/commands";
import { makeEdaProfile } from "../../test/edaProfile";
import { deferred } from "../../test/fixtures";
import type { DataPreview } from "../../shared/native/types";

vi.mock("../../shared/native/commands", () => ({
  native: { selectionPreview: vi.fn() },
}));
function page(offset: number, columns: string[]): DataPreview {
  return {
    dataset_id: "dataset-1",
    offset,
    total_rows: 120000,
    total_columns: 9,
    column_names: columns,
    row_count: 4,
    rows: Array.from({ length: 4 }, (_, index) =>
      columns.map((name) => `${name}-${offset + index + 1}`),
    ),
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.mocked(native.selectionPreview).mockImplementation(
    async (_id, offset, _limit, columns) => page(offset, columns),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function setup() {
  const profile = makeEdaProfile();
  profile.preview = { ...profile.preview, rows: [], row_count: 0 };
  const onAdd = vi.fn().mockResolvedValue(undefined);
  const onError = vi.fn();
  const view = render(
    <EdaDataTable
      profile={profile}
      busy={false}
      onAdd={onAdd}
      onError={onError}
    />,
  );
  return { onAdd, onError, profile, ...view };
}
const cell = (address: string) =>
  screen.getByRole("gridcell", { name: new RegExp(`^${address}:`) });
const findCell = (address: string) =>
  screen.findByRole("gridcell", { name: new RegExp(`^${address}:`) });
function drag(from: string, to: string) {
  fireEvent.pointerDown(cell(from), { button: 0 });
  fireEvent.pointerOver(cell(to));
  fireEvent.pointerUp(window);
}
function openMenu() {
  fireEvent.contextMenu(screen.getByRole("grid"), {
    clientX: 80,
    clientY: 120,
  });
  return screen.getByRole("menu");
}
function addSelection(destination: "source" | "sample") {
  openMenu();
  fireEvent.click(
    screen.getByRole("menuitem", { name: `Add as a ${destination}` }),
  );
}

it("selects a rectangle in either direction, stops on release, and exports its real row and column range", async () => {
  const { onAdd, profile } = setup();
  expect(screen.queryByText("Add as a source")).toBeNull();
  openMenu();
  expect(
    screen.getByRole("menuitem", { name: "Add as a source" }),
  ).toHaveProperty("disabled", true);
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  await findCell("A1");
  drag("B3", "A1");
  expect(screen.getByLabelText("Selected range").textContent).toBe("A1:B3");
  expect(screen.getAllByRole("gridcell", { selected: true })).toHaveLength(6);
  fireEvent.pointerOver(cell("D4"));
  expect(screen.getByLabelText("Selected range").textContent).toBe("A1:B3");
  addSelection("source");
  expect(onAdd).toHaveBeenCalledWith("source", {
    dataset_id: profile.dataset_id,
    rows: null,
    row_range: { start: 0, end: 3 },
    columns: ["revenue", "quantity"],
  });
  addSelection("sample");
  expect(onAdd).toHaveBeenLastCalledWith(
    "sample",
    expect.objectContaining({
      row_range: { start: 0, end: 3 },
      columns: ["revenue", "quantity"],
    }),
  );
});

it("extends the same rectangle with Shift across row and column pages", async () => {
  const { onAdd } = setup();
  await findCell("A1");
  drag("B2", "B2");
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  await findCell("B6");
  fireEvent.click(screen.getByRole("button", { name: "Next columns" }));
  const first = await findCell("E5");
  expect(first.tabIndex).toBe(0);
  fireEvent.keyDown(first, { key: "ArrowDown", shiftKey: true });
  expect(screen.getByLabelText("Selected range").textContent).toBe("B2:E6");
  fireEvent.pointerDown(await findCell("F6"), { button: 0, shiftKey: true });
  fireEvent.pointerUp(window);
  expect(screen.getByLabelText("Selected range").textContent).toBe("B2:F6");
  addSelection("source");
  expect(onAdd).toHaveBeenCalledWith("source", {
    dataset_id: "dataset-1",
    rows: null,
    row_range: { start: 1, end: 6 },
    columns: ["quantity", "discount", "tax", "profit", "shipping"],
  });
});

it("uses row and column headers and Ctrl+A to include offscreen data", async () => {
  const { onAdd, profile } = setup();
  await findCell("A1");
  fireEvent.click(
    screen.getByRole("button", { name: "Select column discount" }),
  );
  addSelection("sample");
  expect(onAdd).toHaveBeenLastCalledWith("sample", {
    dataset_id: profile.dataset_id,
    rows: null,
    columns: ["discount"],
  });
  fireEvent.click(screen.getByRole("button", { name: "Select row 3" }));
  addSelection("source");
  expect(onAdd).toHaveBeenLastCalledWith("source", {
    dataset_id: profile.dataset_id,
    rows: null,
    row_range: { start: 2, end: 3 },
    columns: profile.exact_columns.map((column) => column.name),
  });
  fireEvent.keyDown(cell("A1"), { key: "a", ctrlKey: true });
  addSelection("source");
  expect(onAdd).toHaveBeenLastCalledWith("source", {
    dataset_id: profile.dataset_id,
    rows: null,
    columns: profile.exact_columns.map((column) => column.name),
  });
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  openMenu();
  expect(
    screen.getByRole("menuitem", { name: "Add as a sample" }),
  ).toHaveProperty("disabled", true);
});

it("replaces the browser menu with exactly two actions and preserves a right-clicked range", async () => {
  const { onAdd } = setup();
  await findCell("A1");
  drag("A1", "C3");
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 100,
    clientY: 150,
  });
  act(() => {
    cell("B2").dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  expect(screen.getByLabelText("Selected range").textContent).toBe("A1:C3");
  const items = screen.getAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Add as a source",
    "Add as a sample",
  ]);
  expect(screen.getByRole("menu").parentElement).toBe(document.body);
  fireEvent.click(items[1]);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(onAdd).toHaveBeenCalledWith("sample", {
    dataset_id: "dataset-1",
    rows: null,
    row_range: { start: 0, end: 3 },
    columns: ["revenue", "quantity", "discount"],
  });
  expect(screen.queryByText("Add as a source")).toBeNull();
});

it("selects an outside cell before opening the context menu and supports keyboard invocation", async () => {
  const { onAdd } = setup();
  await findCell("A1");
  drag("A1", "B2");
  fireEvent.contextMenu(cell("D4"), { clientX: 200, clientY: 150 });
  expect(screen.getByLabelText("Selected range").textContent).toBe("D4:D4");
  const source = screen.getByRole("menuitem", { name: "Add as a source" });
  const sample = screen.getByRole("menuitem", { name: "Add as a sample" });
  expect(document.activeElement).toBe(source);
  fireEvent.keyDown(source, { key: "ArrowDown" });
  expect(document.activeElement).toBe(sample);
  fireEvent.keyDown(sample, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(cell("D4"));
  fireEvent.keyDown(cell("D4"), { key: "F10", shiftKey: true });
  fireEvent.click(screen.getByRole("menuitem", { name: "Add as a source" }));
  expect(onAdd).toHaveBeenCalledWith("source", {
    dataset_id: "dataset-1",
    rows: null,
    row_range: { start: 3, end: 4 },
    columns: ["tax"],
  });
});

it("keeps the popup inside the viewport near its lower-right corner", async () => {
  setup();
  await findCell("A1");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 196, 76),
  );
  fireEvent.contextMenu(cell("A1"), {
    clientX: window.innerWidth - 1,
    clientY: window.innerHeight - 1,
  });
  const menu = screen.getByRole("menu");
  expect(menu.style.left).toBe(`${window.innerWidth - 196 - 8}px`);
  expect(menu.style.top).toBe(`${window.innerHeight - 76 - 8}px`);
});

it("closes the menu on outside clicks and viewport changes and disables actions while saving", async () => {
  const { profile, onAdd, onError, rerender } = setup();
  await findCell("A1");
  drag("A1", "B2");
  openMenu();
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
  openMenu();
  fireEvent.resize(window);
  expect(screen.queryByRole("menu")).toBeNull();
  openMenu();
  rerender(
    <EdaDataTable profile={profile} busy onAdd={onAdd} onError={onError} />,
  );
  expect(
    screen
      .getAllByRole("menuitem")
      .every((item) => item.hasAttribute("disabled")),
  ).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole("menu"));
  expect(onAdd).not.toHaveBeenCalled();
});

it("extends the range and moves keyboard focus when Shift+Arrow crosses a page", async () => {
  setup();
  await findCell("B3");
  drag("B3", "B3");
  fireEvent.keyDown(cell("B3"), { key: "ArrowDown", shiftKey: true });
  fireEvent.keyDown(cell("B4"), { key: "ArrowDown", shiftKey: true });
  const next = await findCell("B5");
  await waitFor(() => expect(document.activeElement).toBe(next));
  expect(screen.getByLabelText("Selected range").textContent).toBe("B3:B5");
  expect(native.selectionPreview).toHaveBeenCalledWith("dataset-1", 4, 4, [
    "revenue",
    "quantity",
    "discount",
    "tax",
  ]);
});

it("advances bounded pages while dragging at the table edge and stops after release", async () => {
  setup();
  await findCell("A2");
  const grid = screen.getByRole("grid").parentElement!;
  vi.spyOn(grid, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 640, 200),
  );
  vi.useFakeTimers();
  fireEvent.pointerDown(cell("A2"), { button: 0 });
  fireEvent.pointerMove(window, { clientX: 100, clientY: 199 });
  await act(async () => {
    vi.advanceTimersByTime(360);
  });
  expect(native.selectionPreview).toHaveBeenCalledWith("dataset-1", 4, 4, [
    "revenue",
    "quantity",
    "discount",
    "tax",
  ]);
  expect(screen.getByLabelText("Selected range").textContent).toBe("A2:A8");
  fireEvent.pointerUp(window);
  const count = vi.mocked(native.selectionPreview).mock.calls.length;
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(native.selectionPreview).toHaveBeenCalledTimes(count);
});

it("ignores obsolete column responses and retries a failed page", async () => {
  const delayed = deferred<DataPreview>();
  vi.mocked(native.selectionPreview)
    .mockReturnValueOnce(delayed.promise)
    .mockRejectedValueOnce(new Error("Snapshot unavailable"));
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Next columns" }));
  await screen.findByRole("alert");
  await act(async () =>
    delayed.resolve(page(0, ["revenue", "quantity", "discount", "tax"])),
  );
  expect(screen.queryByText("revenue-1")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry rows" }));
  await findCell("E1");
  expect(native.selectionPreview).toHaveBeenCalledTimes(3);
});

it("reaches the final partial column page while dragging and keeps it in view", async () => {
  setup();
  await findCell("A1");
  fireEvent.click(screen.getByRole("button", { name: "Next columns" }));
  await findCell("H2");
  const grid = screen.getByRole("grid").parentElement!;
  vi.spyOn(grid, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 640, 200),
  );
  vi.useFakeTimers();
  fireEvent.pointerDown(cell("H2"), { button: 0 });
  fireEvent.pointerMove(window, { clientX: 639, clientY: 80 });
  await act(async () => {
    vi.advanceTimersByTime(360);
  });
  expect(native.selectionPreview).toHaveBeenLastCalledWith("dataset-1", 0, 4, [
    "cost",
  ]);
  expect(screen.getByLabelText("Selected range").textContent).toBe("H2:I2");
  const count = vi.mocked(native.selectionPreview).mock.calls.length;
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(native.selectionPreview).toHaveBeenCalledTimes(count);
  fireEvent.pointerUp(window);
});
