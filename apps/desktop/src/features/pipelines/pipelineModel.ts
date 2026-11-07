import type {
  PipelineConfig,
  PipelineOp,
  PipelineOutput,
} from "../../shared/native/types";

export type PipelineSelection =
  | { kind: "source"; index: number }
  | { kind: "operation"; index: number }
  | { kind: "branch"; output: number; index: number }
  | { kind: "prepare" }
  | { kind: "output"; index?: number }
  | { kind: "review" };

export const operations: { action: PipelineOp["action"]; label: string }[] = [
  { action: "filter", label: "Filter rows" },
  { action: "cast", label: "Change column type" },
  { action: "derive", label: "Create a column" },
  { action: "impute", label: "Fill missing values" },
  { action: "winsorize", label: "Cap extreme values" },
  { action: "drop_nulls", label: "Drop null rows" },
  { action: "drop_duplicates", label: "Remove duplicates" },
  { action: "filter_not_null", label: "Keep non-null values" },
  { action: "limit", label: "Limit rows" },
];

export const splitColumns = (text: string) =>
  text
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

export const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

export function pipelineOutputs(pipeline: PipelineConfig): PipelineOutput[] {
  return pipeline.outputs?.length
    ? pipeline.outputs
    : [
        {
          ...pipeline.sink,
          name: "Output 1",
          transformations: [],
          quality: pipeline.quality,
        },
      ];
}
export function withOutputs(
  pipeline: PipelineConfig,
  outputs: PipelineOutput[],
): PipelineConfig {
  if (!outputs.length) return pipeline;
  const first = outputs[0];
  return {
    ...pipeline,
    outputs,
    sink: {
      path: first.path,
      compression: first.compression,
      partition_by: first.partition_by,
    },
    quality: first.quality,
  };
}
export function updateOutput(
  pipeline: PipelineConfig,
  index: number,
  patch: Partial<PipelineOutput>,
): PipelineConfig {
  return withOutputs(
    pipeline,
    pipelineOutputs(pipeline).map((output, i) =>
      i === index ? { ...output, ...patch } : output,
    ),
  );
}
export function removeSharedStep(
  pipeline: PipelineConfig,
  index: number,
): PipelineConfig {
  const next = {
    ...pipeline,
    transformations: pipeline.transformations.filter((_, i) => i !== index),
  };
  return pipeline.outputs?.length
    ? withOutputs(
        next,
        pipelineOutputs(pipeline).map((output) => ({
          ...output,
          from_step:
            output.from_step != null && output.from_step > index
              ? output.from_step - 1
              : output.from_step,
        })),
      )
    : next;
}

export function insertSharedStep(
  pipeline: PipelineConfig,
  index: number,
  operation: PipelineOp,
): PipelineConfig {
  const next = {
    ...pipeline,
    transformations: [
      ...pipeline.transformations.slice(0, index),
      operation,
      ...pipeline.transformations.slice(index),
    ],
  };
  return pipeline.outputs?.length
    ? withOutputs(
        next,
        pipelineOutputs(pipeline).map((output) => ({
          ...output,
          from_step:
            output.from_step != null && output.from_step > index
              ? output.from_step + 1
              : output.from_step,
        })),
      )
    : next;
}
export function moveSharedStep(
  pipeline: PipelineConfig,
  from: number,
  to: number,
): PipelineConfig {
  if (
    from < 0 ||
    to < 0 ||
    from >= pipeline.transformations.length ||
    to >= pipeline.transformations.length
  )
    return pipeline;
  const order = pipeline.transformations.map((_, index) => index);
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  const next = {
    ...pipeline,
    transformations: order.map((index) => pipeline.transformations[index]),
  };
  return pipeline.outputs?.length
    ? withOutputs(
        next,
        pipelineOutputs(pipeline).map((output) => ({
          ...output,
          from_step:
            output.from_step != null && output.from_step > 0
              ? order.indexOf(output.from_step - 1) + 1
              : output.from_step,
        })),
      )
    : next;
}

export function connectPipeline(
  pipeline: PipelineConfig,
  source: string,
  target: string,
): PipelineConfig | null {
  if (source === target) return null;
  const shared =
    source === "source-0" || source === "imported"
      ? 0
      : /^step-\d+$/.test(source)
        ? Number(source.slice(5)) + 1
        : null;
  const branch = /^branch-(\d+)-(\d+)$/.exec(target);
  const outputIndex = /^output-(\d+)$/.exec(target);
  if (outputIndex && !pipelineOutputs(pipeline)[Number(outputIndex[1])])
    return null;
  if (
    branch &&
    !pipelineOutputs(pipeline)[Number(branch[1])]?.transformations[
      Number(branch[2])
    ]
  )
    return null;
  if (shared != null && shared <= pipeline.transformations.length) {
    if (
      outputIndex &&
      !pipelineOutputs(pipeline)[Number(outputIndex[1])]?.transformations.length
    )
      return updateOutput(pipeline, Number(outputIndex[1]), {
        from_step: shared,
      });
    if (branch && Number(branch[2]) === 0)
      return updateOutput(pipeline, Number(branch[1]), { from_step: shared });
    if (/^step-\d+$/.test(target)) {
      const from = Number(target.slice(5));
      if (!pipeline.transformations[from]) return null;
      const to = shared - (from < shared ? 1 : 0);
      return from === to ? null : moveSharedStep(pipeline, from, to);
    }
  }
  const previous = /^branch-(\d+)-(\d+)$/.exec(source);
  if (previous && branch && previous[1] === branch[1]) {
    if (
      !pipelineOutputs(pipeline)[Number(previous[1])]?.transformations[
        Number(previous[2])
      ]
    )
      return null;
    const index = Number(branch[1]),
      operations = [...pipelineOutputs(pipeline)[index].transformations];
    const from = Number(branch[2]),
      after = Number(previous[2]) + 1,
      to = after - (from < after ? 1 : 0);
    if (from === to) return null;
    const [moved] = operations.splice(from, 1);
    operations.splice(to, 0, moved);
    return updateOutput(pipeline, index, { transformations: operations });
  }
  return null;
}

export const operationLabel = (operation: PipelineOp) =>
  operations.find(({ action }) => action === operation.action)?.label ??
  operation.action;

export function operationDetail(operation: PipelineOp): string {
  if (operation.action === "filter")
    return `${operation.column || "Choose a column"} ${operation.op} ${JSON.stringify(operation.value)}`;
  if (operation.action === "derive")
    return operation.column
      ? `${operation.column} = ${operation.expression || "…"}`
      : "Name your new column";
  if (operation.action === "cast")
    return `${operation.column || "Choose a column"} → ${operation.to}`;
  if (operation.action === "limit")
    return `Keep the first ${operation.n.toLocaleString()} rows`;
  if ("column" in operation) return operation.column || "Choose a column";
  return operation.columns?.join(", ") || "All columns";
}

export function operationDefault(action: string): PipelineOp {
  switch (action) {
    case "filter":
      return { action, column: "", op: "gt", value: 0 };
    case "cast":
      return { action, column: "", to: "float64" };
    case "derive":
      return { action, column: "", expression: "" };
    case "impute":
      return { action, column: "", strategy: "median", value: null };
    case "winsorize":
      return { action, column: "", lower: 0.01, upper: 0.99 };
    case "drop_nulls":
    case "drop_duplicates":
      return { action, columns: [] };
    case "filter_not_null":
      return { action, column: "" };
    default:
      return { action: "limit", n: 1000 };
  }
}

export function pipelineIssues(
  pipeline: PipelineConfig,
): { message: string; selection: PipelineSelection }[] {
  const issues: { message: string; selection: PipelineSelection }[] = [];
  if (!pipeline.sources.length)
    issues.push({
      message: "Connect a source file to begin.",
      selection: { kind: "source", index: 0 },
    });
  const names = new Set<string>();
  pipeline.sources.forEach((source, index) => {
    const selection: PipelineSelection = { kind: "source", index };
    if (!source.path.trim())
      issues.push({
        message: `Choose a file for source ${index + 1}.`,
        selection,
      });
    if (!source.name.trim())
      issues.push({ message: `Name source ${index + 1}.`, selection });
    else if (names.has(source.name))
      issues.push({
        message: `Use a unique source name: ${source.name}.`,
        selection,
      });
    names.add(source.name);
  });
  pipeline.transformations.forEach((operation, index) => {
    let message = "";
    if ("column" in operation && !operation.column.trim())
      message = "Choose a column";
    else if (operation.action === "derive" && !operation.expression.trim())
      message = "Enter a SQL expression";
    else if (operation.action === "cast" && !operation.to.trim())
      message = "Choose a target type";
    else if (
      operation.action === "winsorize" &&
      !(
        (operation.lower ?? 0.01) >= 0 &&
        (operation.upper ?? 0.99) <= 1 &&
        (operation.lower ?? 0.01) <= (operation.upper ?? 0.99)
      )
    )
      message = "Use ordered quantiles between 0 and 1";
    else if (
      operation.action === "limit" &&
      (!Number.isSafeInteger(operation.n) || operation.n < 0)
    )
      message = "Enter a non-negative whole row limit";
    if (message)
      issues.push({
        message: `${message} in step ${index + 1}.`,
        selection: { kind: "operation", index },
      });
  });
  if (!pipeline.outputs?.length && !pipeline.sink.path.trim())
    issues.push({
      message: "Choose where to save the result.",
      selection: { kind: "output" },
    });
  if (
    !pipeline.outputs?.length &&
    pipeline.quality &&
    !pipeline.quality.contract.trim()
  )
    issues.push({
      message: "Choose a contract for the output quality gate.",
      selection: { kind: "output" },
    });
  const outputNames = new Set<string>(),
    destinations = new Set<string>();
  pipeline.outputs?.forEach((output, index) => {
    const selection: PipelineSelection = { kind: "output", index };
    if (!output.path.trim())
      issues.push({
        message: `Choose a destination for ${output.name || `output ${index + 1}`}.`,
        selection,
      });
    const path = output.path.replace(/\\/g, "/").toLowerCase();
    if (path && destinations.has(path))
      issues.push({
        message: "Each output needs a distinct destination.",
        selection,
      });
    destinations.add(path);
    if (!output.name.trim() || outputNames.has(output.name))
      issues.push({ message: "Give each output a unique name.", selection });
    outputNames.add(output.name);
    if (
      output.from_step != null &&
      (!Number.isSafeInteger(output.from_step) ||
        output.from_step < 0 ||
        output.from_step > pipeline.transformations.length)
    )
      issues.push({
        message: "Choose an existing shared step for this output.",
        selection,
      });
    if (output.quality && !output.quality.contract.trim())
      issues.push({
        message: `Choose a quality contract for ${output.name}.`,
        selection,
      });
    pipelineIssues({
      ...pipeline,
      outputs: undefined,
      transformations: output.transformations,
      sink: { ...pipeline.sink, path: "branch.parquet" },
      quality: null,
    })
      .filter((issue) => issue.selection.kind === "operation")
      .forEach((issue) =>
        issues.push({
          message: `${output.name}: ${issue.message}`,
          selection: {
            kind: "branch",
            output: index,
            index:
              issue.selection.kind === "operation" ? issue.selection.index : 0,
          },
        }),
      );
  });
  return issues;
}
