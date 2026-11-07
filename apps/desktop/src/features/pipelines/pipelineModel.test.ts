import { expect, it } from "vitest";
import {
  defaultPipeline,
  type PipelineConfig,
} from "../../shared/native/types";
import {
  connectPipeline,
  insertSharedStep,
  moveSharedStep,
  pipelineIssues,
  pipelineOutputs,
  removeSharedStep,
  updateOutput,
  withOutputs,
} from "./pipelineModel";

function branched(): PipelineConfig {
  const pipeline = {
    ...defaultPipeline(),
    sources: [{ name: "data", path: "D:/data.csv" }],
    transformations: [
      { action: "limit" as const, n: 100 },
      { action: "drop_nulls" as const, columns: ["value"] },
    ],
  };
  return withOutputs(pipeline, [
    {
      name: "Prepared",
      path: "D:/prepared.parquet",
      compression: "uncompressed",
      partition_by: [],
      transformations: [],
    },
    {
      name: "Raw",
      path: "D:/raw.parquet",
      compression: "uncompressed",
      partition_by: [],
      from_step: 0,
      transformations: [
        { action: "filter", column: "value", op: "gt", value: 10 },
        { action: "limit", n: 2 },
      ],
    },
  ]);
}
it("defaults new outputs to uncompressed and preserves explicit legacy storage settings", () => {
  expect(defaultPipeline().sink.compression).toBe("uncompressed");
  const legacy = {
    ...defaultPipeline(),
    sink: {
      path: "D:/old.parquet",
      compression: "snappy",
      partition_by: ["region"],
    },
  };
  expect(pipelineOutputs(legacy)[0]).toMatchObject({
    compression: "snappy",
    partition_by: ["region"],
  });
  expect(updateOutput(legacy, 0, { name: "Old" }).sink).toEqual(legacy.sink);
});
it("rewires outputs and branch rules while rejecting cross-branch cycles", () => {
  const pipeline = branched();
  expect(
    connectPipeline(pipeline, "source-0", "output-0")?.outputs?.[0].from_step,
  ).toBe(0);
  expect(
    connectPipeline(pipeline, "step-0", "branch-1-0")?.outputs?.[1].from_step,
  ).toBe(1);
  const reordered = connectPipeline(pipeline, "branch-1-1", "branch-1-0");
  expect(reordered?.outputs?.[1].transformations[0].action).toBe("limit");
  expect(connectPipeline(pipeline, "output-0", "step-0")).toBeNull();
  expect(connectPipeline(pipeline, "branch-1-0", "output-0")).toBeNull();
  expect(connectPipeline(pipeline, "step-0", "step-0")).toBeNull();
  expect(connectPipeline(pipeline, "step-0", "output-99")).toBeNull();
});
it("keeps output attachments aligned when shared nodes are inserted, removed or moved", () => {
  const pipeline = updateOutput(branched(), 0, { from_step: 1 });
  expect(
    insertSharedStep(pipeline, 0, { action: "limit", n: 2 }).outputs?.[0]
      .from_step,
  ).toBe(2);
  expect(removeSharedStep(pipeline, 0).outputs?.[0].from_step).toBe(0);
  const moved = moveSharedStep(pipeline, 0, 1);
  expect(moved.outputs?.[0].from_step).toBe(2);
  expect(moved.outputs?.[0].transformations).toEqual([]);
  expect(
    connectPipeline(pipeline, "source-0", "step-1")?.transformations[0].action,
  ).toBe("drop_nulls");
});
it("validates each output's rule list and destination independently", () => {
  expect(pipelineIssues(branched())).toEqual([]);
  const invalid = updateOutput(branched(), 1, {
    path: "D:/prepared.parquet",
    transformations: [{ action: "filter", column: "", op: "gt", value: 0 }],
  });
  expect(pipelineIssues(invalid)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ selection: { kind: "output", index: 1 } }),
      expect.objectContaining({
        selection: { kind: "branch", output: 1, index: 0 },
      }),
    ]),
  );
});
