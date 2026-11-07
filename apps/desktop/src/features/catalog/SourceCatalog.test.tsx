import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { makeProject } from "../../test/fixtures";
import { SourceCatalog } from "./SourceCatalog";

it("selects project datasets and pages large schemas without expanding the catalog", () => {
  const base = makeProject().catalog[0];
  const entries = Array.from({ length: 40 }, (_, index) => ({
    ...base,
    id: `source-${index}`,
    alias: `table_${index}`,
    path: `D:/table_${index}.csv`,
  }));
  const onExplore = vi.fn(),
    onInspect = vi.fn(),
    onLocate = vi.fn(),
    onRemove = vi.fn();
  const props = {
    compact: true,
    entries,
    sourceStates: { "source-1": "missing" },
    metadata: {
      [entries[0].path]: Array.from(
        { length: 100 },
        (_, index): [string, string] => [`column_${index}`, "Int64"],
      ),
    },
    onExplore,
    onInspect,
    onLocate,
    onRemove,
  };
  const { rerender } = render(<SourceCatalog {...props} />);
  const table = screen.getByRole("table", { name: "Source columns" });
  expect(within(table).getAllByRole("row")).toHaveLength(5);
  expect(screen.getByText("column_0")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next source columns" }));
  expect(screen.getByText("column_4")).toBeTruthy();
  expect(screen.queryByText("column_0")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Explore table_0" }));
  expect(onExplore).toHaveBeenCalledWith(entries[0]);
  fireEvent.change(screen.getByLabelText("Project dataset"), {
    target: { value: "source-1" },
  });
  expect(screen.queryByRole("table")).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: "Explore table_1",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Refresh source" }));
  fireEvent.click(screen.getByRole("button", { name: "Locate" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Inspect schema table_1" }),
  );
  expect(onInspect).toHaveBeenCalledWith(entries[1], true);
  expect(onInspect).toHaveBeenCalledWith(entries[1]);
  expect(onLocate).toHaveBeenCalledWith(entries[1]);
  fireEvent.click(screen.getByRole("button", { name: "Remove table_1" }));
  expect(onRemove).toHaveBeenCalledWith(entries[1]);
  rerender(<SourceCatalog {...props} entries={[entries[0]]} />);
  expect(
    (screen.getByLabelText("Project dataset") as HTMLSelectElement).value,
  ).toBe("source-0");
  expect(screen.getByText("column_0")).toBeTruthy();
});
