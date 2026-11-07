import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { defaultReadOptions } from "../../shared/native/types";
import { ConvertPage } from "./ConvertPage";

function Workspace() {
  const [readOptions, setReadOptions] = useState(defaultReadOptions);
  return (
    <ConvertPage
      readOptions={readOptions}
      onReadOptions={setReadOptions}
      reports={
        <label>
          Report draft
          <input defaultValue="Keep this draft" />
        </label>
      }
      input=""
      output=""
      directory={false}
      setDirectory={vi.fn()}
      target="parquet"
      setTarget={vi.fn()}
      compression="zstd"
      setCompression={vi.fn()}
      partitions=""
      setPartitions={vi.fn()}
      busy={false}
      onInput={vi.fn()}
      onOutput={vi.fn()}
      onRun={vi.fn()}
      onRecord={vi.fn()}
    />
  );
}

it("expands a card without losing drafts and restores keyboard focus with Escape", () => {
  render(<Workspace />);
  fireEvent.change(screen.getByLabelText("Excel sheet"), {
    target: { value: "Sales" },
  });
  fireEvent.change(screen.getByLabelText("Report draft"), {
    target: { value: "Unfinished report" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Expand read options" }));
  expect(screen.queryByRole("region", { name: "Reports & charts" })).toBeNull();
  const sheet = screen.getByLabelText("Excel sheet") as HTMLInputElement;
  expect(sheet.value).toBe("Sales");
  sheet.focus();
  fireEvent.keyDown(sheet, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Expand read options" }),
  );
  expect(
    (screen.getByLabelText("Report draft") as HTMLInputElement).value,
  ).toBe("Unfinished report");
  expect(
    within(
      screen.getByRole("region", { name: "Conversion workspace" }),
    ).getAllByRole("region"),
  ).toHaveLength(4);
});
