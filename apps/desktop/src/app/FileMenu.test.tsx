import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FileMenu } from "./FileMenu";

it("supports keyboard navigation, skips unavailable actions and restores focus on Escape", () => {
  render(
    <FileMenu
      hasProject={false}
      hasWorkspace={false}
      busy={false}
      onAction={vi.fn()}
    />,
  );
  const file = screen.getByRole("menuitem", { name: "File" });
  fireEvent.keyDown(file, { key: "ArrowDown" });
  const menu = screen.getByRole("menu", { name: "File" });
  expect(document.activeElement).toBe(
    within(menu).getByRole("menuitem", { name: "New project…" }),
  );
  expect(
    within(menu)
      .getByRole("menuitem", { name: "Save project" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
  expect(document.activeElement).toBe(
    within(menu).getByRole("menuitem", { name: "Exit" }),
  );
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(file);
});

it("opens with Alt+F, dispatches an action and dismisses on outside clicks", () => {
  const onAction = vi.fn();
  render(<FileMenu hasProject hasWorkspace busy={false} onAction={onAction} />);
  fireEvent.keyDown(window, { key: "f", altKey: true });
  const menu = screen.getByRole("menu", { name: "File" });
  fireEvent.click(
    within(menu).getByRole("menuitem", { name: "Close project" }),
  );
  expect(onAction).toHaveBeenCalledWith("close_project");
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "File" }));
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
});
