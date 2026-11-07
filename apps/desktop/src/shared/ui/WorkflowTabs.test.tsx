import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { JsonEditor } from "./JsonEditor";
import { PageItems } from "./WorkflowPaging";
import { WorkflowTabs } from "./WorkflowTabs";

it("preserves a draft when the user switches tabs and navigates by keyboard", () => {
  const apply = vi.fn();
  render(
    <WorkflowTabs
      label="Editor sections"
      tabs={[
        { name: "Form", content: <p>Form fields</p> },
        {
          name: "JSON",
          content: (
            <JsonEditor
              value="saved"
              label="Configuration JSON"
              onApply={apply}
              validate={(value): value is string => typeof value === "string"}
            />
          ),
        },
      ]}
    />,
  );

  fireEvent.keyDown(screen.getByRole("tab", { name: "Form" }), {
    key: "ArrowRight",
  });
  const editor = screen.getByRole("textbox", { name: "Configuration JSON" });
  fireEvent.change(editor, { target: { value: '"unfinished' } });
  fireEvent.click(screen.getByRole("button", { name: "Apply JSON" }));
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: "Form" }));
  fireEvent.click(screen.getByRole("tab", { name: "JSON" }));
  expect((editor as HTMLTextAreaElement).value).toBe('"unfinished');
  fireEvent.change(editor, { target: { value: '"completed"' } });
  fireEvent.click(screen.getByRole("button", { name: "Apply JSON" }));
  expect(apply).toHaveBeenCalledWith("completed");
});

it("keeps the original item index and bounds the page after deleting the last item", () => {
  const renderItem = (item: string, index: number) => (
    <p key={item}>
      {index + 1}. {item}
    </p>
  );
  const { rerender } = render(
    <PageItems
      items={["First", "Second", "Third"]}
      label="Rules"
      render={renderItem}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Next rules" }));
  fireEvent.click(screen.getByRole("button", { name: "Next rules" }));
  expect(screen.getByText("3. Third")).toBeTruthy();
  expect(screen.queryByText("2. Second")).toBeNull();
  rerender(
    <PageItems items={["First", "Second"]} label="Rules" render={renderItem} />,
  );
  expect(screen.getByText("2. Second")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Next rules" })
      .disabled,
  ).toBe(true);
});
