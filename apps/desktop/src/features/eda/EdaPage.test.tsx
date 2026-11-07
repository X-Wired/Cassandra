import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { EdaPage } from "./EdaPage";
import { makeEdaProfile } from "../../test/edaProfile";
import { makeJob } from "../../test/fixtures";
import { PreviewCard } from "./EdaAnalysisCards";
import { defaultReadOptions } from "../../shared/native/types";

function setup() {
  const profile = makeEdaProfile();
  const onCancel = vi.fn();
  const onScatter = vi.fn();
  render(
    <EdaPage
      profile={profile}
      preview={profile.preview}
      busy={false}
      sources={[
        {
          id: "source-1",
          alias: "data",
          path: profile.path,
          read_options: defaultReadOptions(),
          fingerprint: null,
        },
      ]}
      activeSourceId="source-1"
      sourceStates={{}}
      onSelectSource={vi.fn()}
      catalogState={{ status: "idle" }}
      onCompareAll={vi.fn()}
      coverage="sample"
      onCoverage={vi.fn()}
      density={{ status: "idle" }}
      onDensity={vi.fn()}
      scatter={{ status: "idle" }}
      onScatter={onScatter}
      onOpen={vi.fn().mockResolvedValue(undefined)}
      onPage={vi.fn()}
      onError={vi.fn()}
      jobs={[makeJob("running-1", "running")]}
      onCancel={onCancel}
    />,
  );
  return { profile, onCancel, onScatter };
}

it("uses the catalog source identity when requesting a sampled scatter image", () => {
  const { onScatter } = setup();
  fireEvent.click(screen.getByRole("tab", { name: /Explore/ }));
  fireEvent.change(screen.getByLabelText("Distribution view"), {
    target: { value: "Scatter plot" },
  });
  expect(onScatter).toHaveBeenCalledWith("revenue", "quantity", ["source-1"]);
});

it("keeps four overview cards and gives the explore section to exactly two plot cards", () => {
  setup();
  const tabs = screen.getAllByRole("tab");
  expect(tabs).toHaveLength(2);
  const overview = screen.getByRole("tabpanel");
  expect(within(overview).getAllByRole("region")).toHaveLength(4);
  expect(
    within(overview).getByRole("region", { name: "Data preview" }),
  ).toBeTruthy();
  fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[1].getAttribute("aria-selected")).toBe("true");
  const explore = screen.getByRole("tabpanel");
  expect(within(explore).getAllByRole("region")).toHaveLength(2);
  expect(
    within(explore).queryByRole("region", { name: "Reports & charts" }),
  ).toBeNull();
  expect(
    within(explore).queryByRole("region", { name: "Execution" }),
  ).toBeNull();
  expect(
    within(explore).getByRole("region", { name: "Distributions" }),
  ).toBeTruthy();
  expect(
    within(explore).getByRole("region", { name: "Relationships" }),
  ).toBeTruthy();
});

it("keeps exact totals distinct from sample statistics", () => {
  setup();
  const dataset = screen.getByRole("region", { name: "Dataset" });
  expect(within(dataset).getByText("120,000")).toBeTruthy();
  expect(within(dataset).getByText("Within 50,000 sampled rows")).toBeTruthy();
  const columns = screen.getByRole("region", { name: "Column profile" });
  expect(within(columns).getByText("42.00")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Profile view"), {
    target: { value: "Sample statistics" },
  });
  expect(within(columns).getByText("SAMPLED")).toBeTruthy();
  expect(within(columns).getByText("-1.200")).toBeTruthy();
  expect(within(columns).queryByText("42.00")).toBeNull();
});

it("pages bounded rows and columns, requesting the next native page at the cache boundary", () => {
  const profile = makeEdaProfile();
  const onPage = vi.fn();
  const { rerender } = render(
    <PreviewCard preview={profile.preview} onPage={onPage} />,
  );
  expect(screen.queryByText("revenue-5")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  expect(screen.getByText("revenue-5")).toBeTruthy();
  expect(onPage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  expect(screen.getByText("revenue-9")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  expect(onPage).toHaveBeenCalledWith(10);
  expect(screen.getByText("Loading rows…")).toBeTruthy();
  rerender(
    <PreviewCard
      preview={{
        ...profile.preview,
        offset: 10,
        rows: [["next-page", "2", "3", "4", "5"]],
      }}
      onPage={onPage}
    />,
  );
  expect(screen.getByText("next-page")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Preview columns"), {
    target: { value: "4" },
  });
  expect(screen.queryByRole("columnheader", { name: "revenue" })).toBeNull();
  expect(screen.getByRole("columnheader", { name: "profit" })).toBeTruthy();
});

it("keeps cancellation reachable while plots occupy the workspace", () => {
  const { onCancel } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Cancel active job" }));
  expect(onCancel).toHaveBeenCalledWith("running-1");
});
