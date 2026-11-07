import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type {
  CatalogEntry,
  PipelineConfig,
  PipelineOp,
} from "../../shared/native/types";
import { OperationForm } from "./OperationForm";
import { OutputSettings, SourceSettings } from "./PipelineSettings";
import {
  fileName,
  operationLabel,
  operationDefault,
  operations,
  pipelineIssues,
  pipelineOutputs,
  updateOutput,
  withOutputs,
  removeSharedStep,
  moveSharedStep,
  type PipelineSelection,
} from "./pipelineModel";

export function AddPipelineStep({
  disabled,
  onAdd,
}: {
  disabled: boolean;
  onAdd: (action: string) => void;
}) {
  const [action, setAction] = useState("filter");
  return (
    <div className="pipeline-add-step">
      <label>
        Add a step
        <select
          value={action}
          onChange={(event) => setAction(event.target.value)}
        >
          {operations.map((operation) => (
            <option value={operation.action} key={operation.action}>
              {operation.label}
            </option>
          ))}
        </select>
      </label>
      <button
        className="button secondary small"
        disabled={disabled}
        onClick={() => onAdd(action)}
      >
        + Add step
      </button>
    </div>
  );
}

export function PipelineInspector({
  pipeline,
  selection,
  onChange,
  onSelect,
  onChooseSource,
  onChooseOutput,
  onChooseContract,
  onAdvanced,
  onAdd,
  onAddOutput,
  catalog = [],
  sourceStates = {},
}: {
  pipeline: PipelineConfig;
  selection: PipelineSelection;
  onChange: (pipeline: PipelineConfig) => void;
  onSelect: (selection: PipelineSelection) => void;
  onChooseSource: (index: number) => void;
  onChooseOutput: (index?: number) => void;
  onChooseContract: (index?: number) => void;
  onAdvanced: () => void;
  onAdd: (action: string) => void;
  onAddOutput: () => void;
  catalog?: CatalogEntry[];
  sourceStates?: Record<string, string>;
}) {
  const issues = pipelineIssues(pipeline);
  const source =
    selection.kind === "source" ? pipeline.sources[selection.index] : null;
  const outputs = pipelineOutputs(pipeline);
  const operationList =
    selection.kind === "branch"
      ? (outputs[selection.output]?.transformations ?? [])
      : pipeline.transformations;
  const operation =
    selection.kind === "operation" || selection.kind === "branch"
      ? operationList[selection.index]
      : null;
  const editOperations = (operations: PipelineOp[]) =>
    onChange(
      selection.kind === "branch"
        ? updateOutput(pipeline, selection.output, {
            transformations: operations,
          })
        : { ...pipeline, transformations: operations },
    );
  const outputIndex = selection.kind === "output" ? (selection.index ?? 0) : 0;
  const output = outputs[outputIndex] ?? outputs[0];
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= operationList.length) return;
    const next = [...operationList];
    [next[index], next[target]] = [next[target], next[index]];
    if (selection.kind === "operation")
      onChange(moveSharedStep(pipeline, index, target));
    else editOperations(next);
    onSelect(
      selection.kind === "branch"
        ? { ...selection, index: target }
        : { kind: "operation", index: target },
    );
  };
  return (
    <aside className="pipeline-inspector" aria-label="Step settings">
      <header>
        <SlidersHorizontal size={15} />
        <h2>
          {selection.kind === "review"
            ? "Review your pipeline"
            : "Step settings"}
        </h2>
      </header>
      <div className="pipeline-inspector-body">
        {selection.kind === "source" && source ? (
          <SourceSettings
            source={source}
            catalog={catalog}
            sourceStates={sourceStates}
            onChoose={() => onChooseSource(selection.index)}
            onChange={(next) =>
              onChange({
                ...pipeline,
                sources: pipeline.sources.map((value, index) =>
                  index === selection.index ? next : value,
                ),
                joins: pipeline.joins.map((join) => ({
                  ...join,
                  left: join.left === source.name ? next.name : join.left,
                  right: join.right === source.name ? next.name : join.right,
                })),
              })
            }
            canRemove={
              !pipeline.joins.some(
                (join) =>
                  join.left === source.name || join.right === source.name,
              )
            }
            onRemove={() => {
              onChange({
                ...pipeline,
                sources: pipeline.sources.filter(
                  (_, index) => index !== selection.index,
                ),
              });
              onSelect({ kind: "source", index: 0 });
            }}
          />
        ) : selection.kind === "source" ? (
          <>
            <div className="pipeline-inspector-intro">
              <h3>Connect a source</h3>
              <p>
                Start with a dataset on this device. You can revisit every step
                as you build.
              </p>
            </div>
            <div className="pipeline-tip">
              <strong>A flexible path</strong>
              <p>
                Preparation steps are optional. Send your source directly to
                output when it is ready.
              </p>
            </div>
            <button
              className="button secondary small"
              onClick={() => onSelect({ kind: "output" })}
            >
              Set up output first
              <ChevronRight size={14} />
            </button>
          </>
        ) : (selection.kind === "operation" || selection.kind === "branch") &&
          operation ? (
          <>
            <div className="pipeline-inspector-intro">
              <span className="pipeline-eyebrow">
                {selection.kind === "branch"
                  ? `${outputs[selection.output]?.name} · RULE`
                  : "STEP"}{" "}
                {selection.index + 1}
              </span>
              <h3>{operationLabel(operation)}</h3>
              <p>Changes take effect on the next run.</p>
            </div>
            <div className="pipeline-step-actions">
              <button
                className="button secondary small"
                aria-label="Move step up"
                disabled={selection.index === 0}
                onClick={() => move(selection.index, -1)}
              >
                <ArrowUp size={14} />
                Up
              </button>
              <button
                className="button secondary small"
                aria-label="Move step down"
                disabled={selection.index === operationList.length - 1}
                onClick={() => move(selection.index, 1)}
              >
                <ArrowDown size={14} />
                Down
              </button>
              <button
                className="pipeline-icon-button pipeline-remove"
                aria-label="Remove step"
                onClick={() => {
                  if (selection.kind === "branch") {
                    editOperations(
                      operationList.filter(
                        (_, index) => index !== selection.index,
                      ),
                    );
                    onSelect({ kind: "output", index: selection.output });
                  } else {
                    onChange(removeSharedStep(pipeline, selection.index));
                    onSelect({ kind: "prepare" });
                  }
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
            <OperationForm
              key={`${selection.index}-${operation.action}`}
              operation={operation}
              onChange={(next) =>
                editOperations(
                  operationList.map((value, index) =>
                    index === selection.index ? next : value,
                  ),
                )
              }
            />
          </>
        ) : selection.kind === "output" ? (
          <>
            <label>
              Selected output
              <select
                value={outputIndex}
                onChange={(event) =>
                  onSelect({
                    kind: "output",
                    index: Number(event.target.value),
                  })
                }
              >
                {outputs.map((value, index) => (
                  <option key={index} value={index}>
                    {value.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Output name
              <input
                value={output.name}
                onChange={(event) =>
                  onChange(
                    updateOutput(pipeline, outputIndex, {
                      name: event.target.value,
                    }),
                  )
                }
              />
            </label>
            <label>
              Apply shared steps through
              <select
                value={output.from_step ?? "all"}
                onChange={(event) =>
                  onChange(
                    updateOutput(pipeline, outputIndex, {
                      from_step:
                        event.target.value === "all"
                          ? null
                          : Number(event.target.value),
                    }),
                  )
                }
              >
                <option value="all">All shared steps</option>
                <option value={0}>Source data</option>
                {pipeline.transformations.map((step, index) => (
                  <option key={index} value={index + 1}>
                    {index + 1}. {operationLabel(step)}
                  </option>
                ))}
              </select>
            </label>
            <OutputSettings
              pipeline={{ ...pipeline, sink: output, quality: output.quality }}
              onChange={(next) =>
                onChange(
                  updateOutput(pipeline, outputIndex, {
                    path: next.sink.path,
                    compression: next.sink.compression,
                    partition_by: next.sink.partition_by,
                    quality: next.quality,
                  }),
                )
              }
              onChoose={() => onChooseOutput(outputIndex)}
              onChooseContract={() => onChooseContract(outputIndex)}
            />
            <h3>Rules for this output</h3>
            <p>
              Applied after the selected shared steps. Other outputs keep their
              own rules.
            </p>
            {output.transformations.map((step, index) => (
              <button
                key={index}
                className="pipeline-tool"
                onClick={() =>
                  onSelect({ kind: "branch", output: outputIndex, index })
                }
              >
                {index + 1}. {operationLabel(step)}
              </button>
            ))}
            <AddPipelineStep
              disabled={!pipeline.sources.length}
              onAdd={(action) => {
                onChange(
                  updateOutput(pipeline, outputIndex, {
                    transformations: [
                      ...output.transformations,
                      operationDefault(action),
                    ],
                  }),
                );
                onSelect({
                  kind: "branch",
                  output: outputIndex,
                  index: output.transformations.length,
                });
              }}
            />
            <button className="button secondary small" onClick={onAddOutput}>
              Add output
            </button>
            {outputs.length > 1 && (
              <button
                className="button secondary small pipeline-remove"
                onClick={() => {
                  onChange(
                    withOutputs(
                      pipeline,
                      outputs.filter((_, index) => index !== outputIndex),
                    ),
                  );
                  onSelect({ kind: "output", index: 0 });
                }}
              >
                Remove output
              </button>
            )}
          </>
        ) : selection.kind === "prepare" ? (
          <>
            <div className="pipeline-inspector-intro">
              <h3>Prepare your data</h3>
              <p>
                Add only the steps you need. Their order determines how the
                result is built.
              </p>
            </div>
            <AddPipelineStep
              disabled={!pipeline.sources.length}
              onAdd={onAdd}
            />
            {!pipeline.sources.length && (
              <p>Connect a source before adding steps.</p>
            )}
          </>
        ) : (
          <>
            <div className="pipeline-inspector-intro">
              <h3>
                {issues.length ? "A few things to finish" : "Ready to run"}
              </h3>
              <p>
                {issues.length
                  ? "Select an item below to complete your setup."
                  : "Review each destination, then run to create your outputs."}
              </p>
            </div>
            <dl className="pipeline-review-summary">
              <div>
                <dt>Source</dt>
                <dd>{pipeline.sources[0]?.name || "Not connected"}</dd>
              </div>
              <div>
                <dt>Shared steps</dt>
                <dd>{pipeline.transformations.length} steps</dd>
              </div>
              <div>
                <dt>Outputs</dt>
                <dd>{outputs.length} destinations</dd>
              </div>
              {outputs.map((value, index) => (
                <div key={index}>
                  <dt>{value.name}</dt>
                  <dd>
                    <button
                      className="pipeline-text-button"
                      title={value.path || undefined}
                      onClick={() => onSelect({ kind: "output", index })}
                    >
                      {value.path
                        ? fileName(value.path)
                        : "Choose a destination"}
                    </button>
                    <small>
                      {value.from_step ?? pipeline.transformations.length}{" "}
                      shared
                      {" · "}
                      {value.transformations.length} output rules
                    </small>
                  </dd>
                </div>
              ))}
            </dl>
            {pipeline.joins.length > 0 && (
              <div className="pipeline-tip">
                <p>Saved joins are preserved in this imported pipeline.</p>
                <button className="pipeline-text-button" onClick={onAdvanced}>
                  View Advanced JSON
                </button>
              </div>
            )}
            {issues.length ? (
              <ul className="pipeline-issue-list">
                {issues.map((issue, index) => (
                  <li key={index}>
                    <button onClick={() => onSelect(issue.selection)}>
                      {issue.message}
                      <ChevronRight size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="pipeline-ready">
                <Check size={15} />
                Source and destinations configured
              </div>
            )}
          </>
        )}
        {selection.kind !== "review" &&
          issues
            .filter(
              (issue) =>
                JSON.stringify(issue.selection) === JSON.stringify(selection),
            )
            .map((issue, index) => (
              <small className="pipeline-field-hint" key={index}>
                {issue.message}
              </small>
            ))}
      </div>
    </aside>
  );
}
