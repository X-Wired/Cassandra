import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RecordPage } from "./RecordPage";
import { makeJob, makeRun } from "../../test/fixtures";

it("shows all four cards together with cancellation and retained run notes reachable", () => {
  const run = makeRun();
  run.status = "failed";
  run.error = { code: "publication", message: "Output is unavailable" };
  run.warnings = ["A useful retained warning"];
  run.outputs = ["D:/reports/report.html"];
  const onCancel = vi.fn();
  render(
    <RecordPage
      settings={<span>Execution settings content</span>}
      plan={run.plan}
      latestRun={run}
      jobs={[makeJob("running-1", "running")]}
      onCancel={onCancel}
    />,
  );
  for (const name of ["Jobs", "Settings", "Preflight", "Last run"])
    expect(screen.getByRole("region", { name })).toBeTruthy();
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.getByText("Execution settings content")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel job running-1" }));
  expect(onCancel).toHaveBeenCalledWith("running-1");
  const latest = screen.getByRole("region", { name: "Last run" });
  expect(within(latest).getByRole("alert").textContent).toBe(
    "Output is unavailable",
  );
  fireEvent.click(
    within(latest).getByRole("button", { name: "Next run notes" }),
  );
  expect(within(latest).getByText("A useful retained warning")).toBeTruthy();
  fireEvent.click(
    within(latest).getByRole("button", { name: "Next run notes" }),
  );
  expect(within(latest).getByText("D:/reports/report.html")).toBeTruthy();
});

it("lists several jobs per page, keeps active work first and pages the complete history", () => {
  const jobs = Array.from({ length: 8 }, (_, i) => ({
    ...makeJob(`job-${i}`),
    title: `Workflow ${i}`,
  }));
  jobs[6].status = "running";
  jobs[7].status = "queued";
  jobs[1].status = "failed";
  jobs[1].error = {
    code: "read_failed",
    message: "Source file is unavailable",
    recoverable: true,
  };
  const { rerender } = render(
    <RecordPage
      settings={null}
      plan={null}
      latestRun={null}
      jobs={jobs}
      onCancel={vi.fn()}
    />,
  );
  const region = screen.getByRole("region", { name: "Jobs" });
  const rows = within(region).getAllByRole("listitem");
  expect(rows).toHaveLength(4);
  expect(rows[0].textContent).toContain("Workflow 6");
  expect(rows[1].textContent).toContain("Workflow 7");
  expect(within(region).getByText("Source file is unavailable")).toBeTruthy();
  expect(within(region).queryByRole("combobox")).toBeNull();
  fireEvent.click(within(region).getByRole("button", { name: "Next jobs" }));
  for (const index of [2, 3, 4, 5])
    expect(within(region).getByText(`Workflow ${index}`)).toBeTruthy();
  rerender(
    <RecordPage
      settings={null}
      plan={null}
      latestRun={null}
      jobs={[jobs[6]]}
      onCancel={vi.fn()}
    />,
  );
  expect(within(region).getAllByRole("listitem")).toHaveLength(1);
  expect(
    within(region)
      .getByRole("button", { name: "Previous jobs" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

it("keeps each empty card understandable before the first workflow", () => {
  render(
    <RecordPage
      settings={<span>Execution settings content</span>}
      plan={null}
      latestRun={null}
      jobs={[]}
      onCancel={vi.fn()}
    />,
  );
  expect(screen.getByText("Background jobs will appear here.")).toBeTruthy();
  expect(
    screen.getByText("Run a workflow to inspect its execution plan."),
  ).toBeTruthy();
  expect(
    screen.getByText("The latest execution report will remain available here."),
  ).toBeTruthy();
});
