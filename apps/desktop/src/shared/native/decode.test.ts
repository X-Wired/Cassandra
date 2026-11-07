import { describe, it, expect } from "vitest";
import {
  decode,
  isPreview,
  isWorkflowResponse,
  isPipeline,
  isCatalogExploration,
  isPlotDensity,
  isPlotScatter,
} from "./decode";
import { makeEdaProfile } from "../../test/edaProfile";
import { defaultPipeline } from "./types";
import { makeResponse, makeScatter } from "../../test/fixtures";
describe("native boundary", () => {
  it("accepts native scatter PNGs and rejects invalid image payloads and counts", () => {
    const scatter = makeScatter("full");
    expect(isPlotScatter(scatter)).toBe(true);
    expect(isPlotScatter({ ...scatter, png_base64: "<svg onload=bad>" })).toBe(
      false,
    );
    expect(isPlotScatter({ ...scatter, width: 0 })).toBe(false);
    expect(
      isPlotScatter({
        ...scatter,
        datasets: [{ ...scatter.datasets[0], plotted_rows: 120001 }],
      }),
    ).toBe(false);
  });
  it("validates plot coverage and full-density grid dimensions", () => {
    const profile = makeEdaProfile();
    const dataset = {
      coverage: "sample",
      source_id: "sales",
      alias: "sales",
      path: profile.path,
      row_count: profile.row_count,
      column_count: profile.column_count,
      exact_columns: profile.exact_columns,
      columns: profile.sample_profile.columns,
      correlation: profile.sample_profile.correlation,
      pairplot: profile.sample_profile.pairplot,
      sampling: profile.sampling,
    };
    expect(isCatalogExploration({ datasets: [dataset], failures: [] })).toBe(
      true,
    );
    expect(
      isCatalogExploration({
        datasets: [{ ...dataset, coverage: "fake" }],
        failures: [],
      }),
    ).toBe(false);
    const grid = {
      source_id: "data",
      alias: "data",
      x_edges: [0, 1, 2],
      y_edges: [0, 1],
      counts: [[10, 20]],
      paired_rows: 30,
      total_rows: 30,
    };
    expect(isPlotDensity({ x: "x", y: "y", grids: [grid], failures: [] })).toBe(
      true,
    );
    expect(
      isPlotDensity({
        x: "x",
        y: "y",
        grids: [{ ...grid, counts: [[1]] }],
        failures: [],
      }),
    ).toBe(false);
  });
  it("rejects ragged previews", () => {
    expect(() =>
      decode(
        {
          dataset_id: "x",
          row_count: 1,
          column_names: ["id"],
          rows: [[]],
          offset: 0,
          total_rows: 1,
          total_columns: 1,
        },
        isPreview,
        "preview",
      ),
    ).toThrow("Invalid preview");
  });
  it("validates versioned payloads and nested metrics", () => {
    expect(isWorkflowResponse(makeResponse())).toBe(true);
    const value = JSON.parse(JSON.stringify(makeResponse()));
    value.result.profile.sampling.sampled_rows = "50000";
    expect(isWorkflowResponse(value)).toBe(false);
  });
  it("preserves all pipeline fields and rejects unsupported operations", () => {
    const pipeline = defaultPipeline();
    pipeline.quality = { contract: "contract.yaml", mode: "report" };
    pipeline.transformations = [{ action: "filter_not_null", column: "id" }];
    expect(isPipeline(pipeline)).toBe(true);
    expect(
      isPipeline({
        ...pipeline,
        transformations: [{ action: "shell", command: "x" }],
      }),
    ).toBe(false);
  });
  it("validates independent pipeline outputs and their retained publication results", () => {
    const output = {
      name: "Filtered",
      path: "out.parquet",
      compression: "uncompressed",
      partition_by: [],
      from_step: 0,
      transformations: [{ action: "limit", n: 2 }],
      quality: null,
    };
    expect(isPipeline({ ...defaultPipeline(), outputs: [output] })).toBe(true);
    expect(
      isPipeline({
        ...defaultPipeline(),
        outputs: [{ ...output, from_step: -1 }],
      }),
    ).toBe(false);
    expect(
      isPipeline({
        ...defaultPipeline(),
        outputs: [{ ...output, transformations: [{ action: "shell" }] }],
      }),
    ).toBe(false);
    const response = makeResponse();
    if (response.result?.kind !== "profile")
      throw new Error("Profile fixture missing");
    const payload = {
      kind: "pipeline",
      profile: response.result.profile,
      output_path: "out.parquet",
      quality: null,
      outputs: [
        {
          name: "Filtered",
          output_path: "out.parquet",
          rows: 2,
          published: false,
          quality: null,
        },
      ],
    };
    expect(isWorkflowResponse({ ...response, result: payload })).toBe(true);
    expect(
      isWorkflowResponse({
        ...response,
        result: {
          ...payload,
          outputs: [{ ...payload.outputs[0], published: "false" }],
        },
      }),
    ).toBe(false);
  });
});
