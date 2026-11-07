import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ScalarField } from "./ScalarField";
it("edits text values without requiring JSON syntax", () => {
  const change = vi.fn();
  render(<ScalarField value="before" label="Filter value" onChange={change} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Filter value" }), {
    target: { value: 'text "with quotes"' },
  });
  expect(change).toHaveBeenCalledWith('text "with quotes"');
});
it("changes scalar types explicitly", () => {
  const change = vi.fn();
  render(<ScalarField value="text" label="Allowed value" onChange={change} />);
  fireEvent.change(screen.getByRole("combobox", { name: "Value type" }), {
    target: { value: "number" },
  });
  expect(change).toHaveBeenCalledWith(0);
});
