import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { SqlResultsTable } from "./SqlResultsTable";
import { native } from "../../shared/native/commands";
import { deferred } from "../../test/fixtures";
import type { DataPreview } from "../../shared/native/types";

vi.mock("../../shared/native/commands", () => ({
  native: { selectionPreview: vi.fn() },
}));
function data(
  id = "query",
  offset = 0,
  count = 100,
  columns = Array.from({ length: 7 }, (_, index) => `c${index}`),
): DataPreview {
  return {
    dataset_id: id,
    offset,
    row_count: count,
    total_rows: 5000,
    total_columns: columns.length,
    column_names: columns,
    rows: Array.from({ length: count }, (_, index) =>
      columns.map((name) => `${name}-${offset + index}`),
    ),
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(native.selectionPreview).mockImplementation(
    async (id, offset, count, columns) => data(id, offset, count, columns),
  );
});

it("shows all seven result columns in one scrollable table without pagers", () => {
  render(
    <SqlResultsTable preview={{ ...data("query", 0, 2), total_rows: 2 }} />,
  );
  const scroll = screen.getByRole("region", {
    name: "Scrollable query results",
  });
  expect(within(scroll).getByRole("columnheader", { name: "c6" })).toBeTruthy();
  expect(within(scroll).getByText("c6-1")).toBeTruthy();
  expect(screen.queryByLabelText("Preview columns")).toBeNull();
  expect(screen.queryByRole("button", { name: "Next rows" })).toBeNull();
  expect(native.selectionPreview).not.toHaveBeenCalled();
});

it("loads bounded windows when scrolling vertically and horizontally beyond the initial preview", async () => {
  const columns = Array.from({ length: 130 }, (_, index) => `c${index}`);
  render(
    <SqlResultsTable
      preview={{ ...data(), total_columns: 130 }}
      columns={columns}
    />,
  );
  const scroll = screen.getByRole("region", {
    name: "Scrollable query results",
  });
  fireEvent.scroll(scroll, { target: { scrollTop: 14000, scrollLeft: 16000 } });
  await waitFor(() => expect(native.selectionPreview).toHaveBeenCalled());
  const [, offset, limit, names] = vi
    .mocked(native.selectionPreview)
    .mock.calls.slice(-1)[0];
  expect(offset).toBeGreaterThan(100);
  expect(limit).toBe(512);
  expect(names.length).toBeLessThanOrEqual(32);
  expect(names).toContain("c100");
  await screen.findByRole("columnheader", { name: "c100" });
  await waitFor(() =>
    expect(
      within(scroll)
        .getAllByRole("cell")
        .some((cell) => cell.textContent?.startsWith("c100-")),
    ).toBe(true),
  );
  expect(within(scroll).getAllByRole("row").length).toBeLessThan(60);
});

it("ignores an obsolete window response and retries a failed visible window", async () => {
  const delayed = deferred<DataPreview>();
  vi.mocked(native.selectionPreview)
    .mockReturnValueOnce(delayed.promise)
    .mockRejectedValueOnce(new Error("Read failed"));
  render(<SqlResultsTable preview={data()} />);
  const scroll = screen.getByRole("region", {
    name: "Scrollable query results",
  });
  fireEvent.scroll(scroll, { target: { scrollTop: 14000 } });
  await waitFor(() => expect(native.selectionPreview).toHaveBeenCalledTimes(1));
  fireEvent.scroll(scroll, { target: { scrollTop: 28000 } });
  await screen.findByRole("alert");
  await act(async () => delayed.resolve(data("query", 384, 512)));
  expect(screen.getByRole("alert").textContent).toContain("Read failed");
  fireEvent.click(screen.getByRole("button", { name: "Retry rows" }));
  await waitFor(() => expect(native.selectionPreview).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
