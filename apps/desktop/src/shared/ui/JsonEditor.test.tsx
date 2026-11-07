import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { JsonEditor } from "./JsonEditor";
import { isOperation } from "../native/decode";
it("preserves incomplete JSON and only applies valid operations", () => {
  const apply = vi.fn();
  render(
    <JsonEditor
      value={{ action: "limit", n: 10 }}
      onApply={apply}
      validate={isOperation}
    />,
  );
  const field = screen.getByRole("textbox");
  fireEvent.change(field, { target: { value: '{"action":' } });
  expect((field as HTMLTextAreaElement).value).toBe('{"action":');
  fireEvent.click(screen.getByRole("button", { name: "Apply JSON" }));
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: '{"action":"limit","n":20}' } });
  fireEvent.click(screen.getByRole("button", { name: "Apply JSON" }));
  expect(apply).toHaveBeenCalledWith({ action: "limit", n: 20 });
});
