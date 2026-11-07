import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Background,
  Controls,
  Handle,
  Panel,
  Position,
  ReactFlow,
  useNodesInitialized,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
  type XYPosition,
} from "@xyflow/react";
import {
  Braces,
  FileSpreadsheet,
  GripHorizontal,
  HardDrive,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import type { PipelineConfig } from "../../shared/native/types";
import {
  connectPipeline,
  fileName,
  operationDetail,
  operationLabel,
  operations,
  pipelineOutputs,
  type PipelineSelection,
} from "./pipelineModel";

type FlowNode = Node<
  {
    label: string;
    detail: string;
    kind: "source" | "operation" | "output" | "imported";
    onSelect: () => void;
    onEdit?: () => void;
    onAdd?: () => void;
    onOutput?: () => void;
    onRemove?: () => void;
    editor?: ReactNode;
  },
  "pipeline"
>;
function PipelineNode({ data, selected }: NodeProps<FlowNode>) {
  const editButton = useRef<HTMLButtonElement>(null);
  const Icon = {
    source: FileSpreadsheet,
    operation: SlidersHorizontal,
    output: HardDrive,
    imported: Braces,
  }[data.kind];
  return (
    <div
      className={`pipeline-node${selected ? " is-selected" : ""}${data.editor ? " pipeline-node-editing" : ""}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && data.editor && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          data.onEdit?.();
          editButton.current?.focus();
        }
      }}
    >
      {data.kind !== "source" && (
        <Handle type="target" position={Position.Top} />
      )}
      <div className="pipeline-node-grip" aria-hidden="true">
        <GripHorizontal size={14} />
      </div>
      <button
        className="nodrag"
        onClick={data.onSelect}
        aria-pressed={selected}
      >
        <span className="pipeline-node-icon">
          <Icon size={18} />
        </span>
        <span className="pipeline-node-copy">
          <strong>{data.label}</strong>
          <small title={data.detail}>{data.detail}</small>
        </span>
      </button>
      <div
        className="pipeline-node-actions nodrag nopan"
        onClick={(event) => event.stopPropagation()}
      >
        {data.onEdit && (
          <button
            ref={editButton}
            aria-label={`${data.editor ? "Close" : "Edit"} ${data.label} on canvas`}
            title="Edit on canvas"
            onClick={data.onEdit}
          >
            {data.editor ? <X size={13} /> : <Pencil size={13} />}Edit
          </button>
        )}
        {data.onAdd && (
          <button
            aria-label={`Add selected step after ${data.label}`}
            title="Add the step chosen in the map toolbar"
            onClick={data.onAdd}
          >
            <Plus size={13} />
            Step
          </button>
        )}
        {data.onOutput && (
          <button
            aria-label={`Branch output from ${data.label}`}
            onClick={data.onOutput}
          >
            <HardDrive size={13} />
            Output
          </button>
        )}
        {data.onRemove && (
          <button
            aria-label={`Remove ${data.label} from canvas`}
            onClick={data.onRemove}
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>
      {data.editor && (
        <div
          className="pipeline-node-editor nodrag nopan nowheel"
          onClick={(event) => event.stopPropagation()}
        >
          {data.editor}
        </div>
      )}
      {data.kind !== "output" && (
        <Handle type="source" position={Position.Bottom} />
      )}
    </div>
  );
}
const nodeTypes = { pipeline: PipelineNode };
function FitCanvas({
  count,
  editing,
  measurementKey,
}: {
  count: number;
  editing: string | null;
  measurementKey: string;
}) {
  const initialized = useNodesInitialized(),
    { fitView } = useReactFlow(),
    width = useStore((state) => state.width),
    height = useStore((state) => state.height);
  useEffect(() => {
    if (initialized)
      void fitView({
        padding: editing
          ? { top: "74px", right: "12px", bottom: "12px", left: "12px" }
          : { top: "74px", right: "12%", bottom: "12%", left: "12%" },
        maxZoom: 1,
        duration: 150,
        ...(editing ? { nodes: [{ id: editing }] } : {}),
      });
  }, [count, initialized, fitView, editing, measurementKey, width, height]);
  return null;
}
export function PipelineCanvas({
  pipeline,
  selection,
  onSelect,
  onAdvanced,
  onChange,
  onAdd,
  onAddOutput,
  onRemove,
  renderEditor,
  onEdit,
}: {
  pipeline: PipelineConfig;
  selection: PipelineSelection;
  onSelect: (selection: PipelineSelection) => void;
  onAdvanced: () => void;
  onChange: (pipeline: PipelineConfig) => void;
  onAdd: (action: string, selection: PipelineSelection) => void;
  onAddOutput: (fromStep?: number | null) => void;
  onRemove: (selection: PipelineSelection) => void;
  renderEditor: (
    selection: PipelineSelection,
    onNavigate: (selection: PipelineSelection) => void,
  ) => ReactNode;
  onEdit: (selection: PipelineSelection) => void;
}) {
  const [positions, setPositions] = useState<Record<string, XYPosition>>({});
  const [dimensions, setDimensions] = useState<
    Record<string, { width: number; height: number }>
  >({});
  const [editing, setEditing] = useState<string | null>(null),
    [action, setAction] = useState("filter");
  const navigate = (next: PipelineSelection) => {
    setEditing(
      next.kind === "source"
        ? `source-${next.index}`
        : next.kind === "operation"
          ? `step-${next.index}`
          : next.kind === "branch"
            ? `branch-${next.output}-${next.index}`
            : next.kind === "output"
              ? `output-${next.index ?? 0}`
              : null,
    );
    onEdit(next);
  };
  const addOutput = (fromStep: number | null = null) => {
    const index = pipelineOutputs(pipeline).length;
    onAddOutput(fromStep);
    navigate({ kind: "output", index });
  };
  const addStep = (at: PipelineSelection) => {
    onAdd(action, at);
    const output =
      at.kind === "branch"
        ? at.output
        : at.kind === "output"
          ? (at.index ?? 0)
          : null;
    const index =
      output != null
        ? at.kind === "branch"
          ? at.index + 1
          : pipelineOutputs(pipeline)[output].transformations.length
        : at.kind === "source"
          ? 0
          : at.kind === "operation"
            ? at.index + 1
            : pipeline.transformations.length;
    const next: PipelineSelection =
      output == null
        ? { kind: "operation", index }
        : { kind: "branch", output, index };
    setEditing(output == null ? `step-${index}` : `branch-${output}-${index}`);
    onEdit(next);
  };
  const { nodes, edges } = (() => {
    const nodes: FlowNode[] = [],
      edges: Edge[] = [];
    const outputs = pipelineOutputs(pipeline);
    const selected = (at: PipelineSelection) =>
      JSON.stringify(at) === JSON.stringify(selection) ||
      (at.kind === "output" &&
        selection.kind === "output" &&
        at.index === (selection.index ?? 0));
    const add = (
      id: string,
      position: XYPosition,
      at: PipelineSelection,
      label: string,
      detail: string,
      kind: FlowNode["data"]["kind"],
      from?: number,
    ) => {
      nodes.push({
        id,
        type: "pipeline",
        position: positions[id] ?? position,
        measured: dimensions[id],
        selected: selected(at),
        dragHandle: ".pipeline-node-grip",
        deletable: false,
        focusable: false,
        zIndex: editing === id ? 10 : 0,
        data: {
          label,
          detail,
          kind,
          onSelect: () => onSelect(at),
          onEdit: () => {
            setEditing(editing === id ? null : id);
            if (editing !== id) onEdit(at);
          },
          onAdd: () => addStep(at),
          onOutput:
            from == null
              ? undefined
              : () => {
                  setEditing(null);
                  addOutput(from);
                },
          onRemove:
            at.kind === "operation" ||
            at.kind === "branch" ||
            (at.kind === "output" && outputs.length > 1)
              ? () => {
                  setEditing(null);
                  onRemove(at);
                }
              : undefined,
          editor: editing === id ? renderEditor(at, navigate) : undefined,
        },
      });
    };
    pipeline.sources.forEach((source, index) =>
      add(
        `source-${index}`,
        { x: index * 280, y: 0 },
        { kind: "source", index },
        source.name || `Source ${index + 1}`,
        source.path ? fileName(source.path) : "Choose a file",
        "source",
        index === 0 ? 0 : undefined,
      ),
    );
    let previous = "source-0",
      row = 1;
    if (pipeline.joins.length) {
      nodes.push({
        id: "imported",
        type: "pipeline",
        position: positions.imported ?? { x: 0, y: 160 },
        measured: dimensions.imported,
        data: {
          label: "Imported configuration",
          detail: "Preserved in Advanced JSON",
          kind: "imported",
          onSelect: onAdvanced,
        },
        deletable: false,
        focusable: false,
      });
      pipeline.sources.forEach((_, index) =>
        edges.push({
          id: `imported-${index}`,
          source: `source-${index}`,
          target: "imported",
        }),
      );
      previous = "imported";
      row++;
    }
    const stages = [previous];
    pipeline.transformations.forEach((operation, index) => {
      const id = `step-${index}`;
      add(
        id,
        { x: 0, y: row++ * 160 },
        { kind: "operation", index },
        `${index + 1}. ${operationLabel(operation)}`,
        operationDetail(operation),
        "operation",
        index + 1,
      );
      edges.push({ id: `edge-${id}`, source: previous, target: id });
      previous = id;
      stages.push(id);
    });
    outputs.forEach((output, index) => {
      let branchPrevious =
        stages[output.from_step ?? pipeline.transformations.length] ?? previous;
      let y = row * 160;
      const x = (index - (outputs.length - 1) / 2) * 320;
      output.transformations.forEach((operation, step) => {
        const id = `branch-${index}-${step}`;
        add(
          id,
          { x, y },
          { kind: "branch", output: index, index: step },
          `${output.name} · ${operationLabel(operation)}`,
          operationDetail(operation),
          "operation",
        );
        edges.push({ id: `edge-${id}`, source: branchPrevious, target: id });
        branchPrevious = id;
        y += 160;
      });
      const id = `output-${index}`;
      add(
        id,
        { x, y },
        { kind: "output", index },
        output.name,
        output.path ? fileName(output.path) : "Choose a destination",
        "output",
      );
      edges.push({ id: `edge-${id}`, source: branchPrevious, target: id });
    });
    return { nodes, edges };
  })();
  const handleNodesChange = (changes: NodeChange<FlowNode>[]) => {
    if (
      changes.some(
        (change) => change.type === "dimensions" && change.dimensions,
      )
    ) {
      setDimensions((current) => {
        let next = current;
        for (const change of changes) {
          if (change.type !== "dimensions" || !change.dimensions) continue;
          if (
            current[change.id]?.width === change.dimensions.width &&
            current[change.id]?.height === change.dimensions.height
          )
            continue;
          if (next === current) next = { ...current };
          next[change.id] = change.dimensions;
        }
        return next;
      });
    }
    if (
      !changes.some((change) => change.type === "position" && change.position)
    )
      return;
    setPositions((current) => {
      const next = { ...current };
      for (const change of changes)
        if (change.type === "position" && change.position)
          next[change.id] = change.position;
      return next;
    });
  };
  return (
    <ReactFlow<FlowNode>
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      onNodesChange={handleNodesChange}
      onNodeClick={(_, node) => node.data.onSelect()}
      onNodeDoubleClick={(_, node) => node.data.onEdit?.()}
      isValidConnection={(connection) =>
        !!connectPipeline(pipeline, connection.source, connection.target)
      }
      onConnect={(connection) => {
        const next = connectPipeline(
          pipeline,
          connection.source,
          connection.target,
        );
        if (next) {
          onChange(next);
          setEditing(null);
          onSelect({ kind: "review" });
        }
      }}
      fitView
      fitViewOptions={{
        padding: { top: "74px", right: "12%", bottom: "12%", left: "12%" },
        maxZoom: 1,
      }}
      minZoom={0.1}
      maxZoom={1.5}
      nodesConnectable
      edgesFocusable={false}
      elementsSelectable={false}
      deleteKeyCode={null}
      proOptions={{ hideAttribution: true }}
    >
      <Background color="var(--line2)" gap={20} size={1} />
      <Controls showInteractive={false} />
      <Panel position="top-left" className="pipeline-map-toolbar nodrag nopan">
        <label>
          Map step type
          <select
            aria-label="Map step type"
            value={action}
            onChange={(event) => setAction(event.target.value)}
          >
            {operations.map((operation) => (
              <option key={operation.action} value={operation.action}>
                {operation.label}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button secondary small"
          onClick={() => addStep(selection)}
        >
          <Plus size={13} />
          Step
        </button>
        <button className="button secondary small" onClick={() => addOutput()}>
          <HardDrive size={13} />
          Output
        </button>
      </Panel>
      <FitCanvas
        count={nodes.length}
        editing={nodes.some((node) => node.id === editing) ? editing : null}
        measurementKey={JSON.stringify(
          editing ? dimensions[editing] : dimensions,
        )}
      />
    </ReactFlow>
  );
}
