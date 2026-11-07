import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PagedDataTable } from "./PagedDataTable";
import { makeEdaProfile } from "../../test/edaProfile";

it("exposes retry after a failed page read and resets paging for a new result owner", () => {
  const { preview } = makeEdaProfile();
  const onPage = vi.fn();
  const { rerender } = render(
    <PagedDataTable
      key={preview.dataset_id}
      preview={preview}
      onPage={onPage}
      loading={false}
    />,
  );
  for (let page = 0; page < 3; page++)
    fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  expect(onPage).toHaveBeenCalledWith(10);
  fireEvent.click(screen.getByRole("button", { name: "Retry rows" }));
  expect(onPage).toHaveBeenCalledTimes(2);
  const next = {
    ...preview,
    dataset_id: "second-query",
    rows: [["new-result"]],
    total_rows: 1,
  };
  rerender(
    <PagedDataTable
      key={next.dataset_id}
      preview={next}
      onPage={onPage}
      loading={false}
    />,
  );
  expect(screen.getByText("new-result")).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Previous rows" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});
