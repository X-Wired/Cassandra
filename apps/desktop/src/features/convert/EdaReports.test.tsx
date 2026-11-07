import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { EdaReports } from "./EdaReports";
import { makeProject } from "../../test/fixtures";
import { chooseDirectory } from "../../shared/native/commands";

vi.mock("../../shared/native/commands", () => ({ chooseDirectory: vi.fn() }));
it("exports the chosen catalog source from Convert and retains folder selection and error handling", async () => {
  const sources = makeProject().catalog;
  const onRun = vi.fn(),
    setReportDirectory = vi.fn(),
    onError = vi.fn();
  const props = {
    sources,
    activeId: "",
    sourceStates: {},
    reportChoice: "interactive",
    setReportChoice: vi.fn(),
    reportDirectory: "D:/reports",
    setReportDirectory,
    plotDirectory: "",
    setPlotDirectory: vi.fn(),
    busy: false,
    onRun,
    onError,
  };
  const { rerender } = render(<EdaReports {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Generate EDA" }));
  expect(onRun).toHaveBeenCalledWith(sources[0].id);
  vi.mocked(chooseDirectory).mockResolvedValueOnce("D:/next");
  fireEvent.click(screen.getByRole("button", { name: "D:/reports" }));
  await waitFor(() =>
    expect(setReportDirectory).toHaveBeenCalledWith("D:/next"),
  );
  vi.mocked(chooseDirectory).mockRejectedValueOnce(
    new Error("Folder unavailable"),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Optional: PNG chart folder" }),
  );
  await waitFor(() => expect(onError).toHaveBeenCalled());
  rerender(
    <EdaReports {...props} sourceStates={{ [sources[0].id]: "missing" }} />,
  );
  expect(
    (screen.getByRole("button", { name: "Generate EDA" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(screen.getByRole("alert")).toBeTruthy();
});
