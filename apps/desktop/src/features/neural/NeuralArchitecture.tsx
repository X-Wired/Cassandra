import {
  Background,
  Controls,
  Position,
  ReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import type { NeuralLayer } from "../../shared/native/neural";

export const activationLabel = {
  relu: "ReLU",
  tanh: "Tanh",
  sigmoid: "Sigmoid",
};

export function NeuralArchitecture({
  layers,
  inputs,
  hasClusterFeatures,
  dropoutRate,
  outputs,
  classification,
  selected,
  weights,
  editable,
  onSelect,
  onAdd,
  onRemove,
  onMove,
}: {
  layers: NeuralLayer[];
  inputs: number;
  hasClusterFeatures: boolean;
  dropoutRate: number;
  outputs: number | null;
  classification: boolean;
  selected: number;
  weights: number[][][] | undefined;
  editable: boolean;
  onSelect: (index: number) => void;
  onAdd: () => void;
  onRemove: () => void;
  onMove: (offset: -1 | 1) => void;
}) {
  const topology = [
    {
      label: "Input",
      units: inputs,
      detail: hasClusterFeatures ? "Predictors + K-means" : "Predictors",
    },
    ...layers.map((layer, index) => ({
      label: "Dense " + (index + 1),
      units: layer.units,
      detail:
        activationLabel[layer.activation] +
        (dropoutRate > 0
          ? " · Dropout " + (dropoutRate * 100).toLocaleString() + "%"
          : ""),
    })),
    {
      label: "Output",
      units: outputs,
      detail: classification ? "Class logits" : "Linear",
    },
  ];
  const parameters = topology
    .slice(1)
    .reduce(
      (sum, layer, index) =>
        sum + (layer.units ?? 0) * ((topology[index].units ?? 0) + 1),
      0,
    );
  const nodes: Node[] = topology.map(({ label, units, detail }, index) => ({
    id: String(index),
    position: { x: index * 180, y: 0 },
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    selected: selected === index - 1,
    ariaLabel: [label, units ?? "unresolved", detail].join(", "),
    data: {
      label: (
        <div className="neural-layer-node">
          <strong>{label}</strong>
          <div className="neural-units" aria-hidden="true">
            {Array.from({ length: Math.min(units ?? 0, 8) }, (_, unit) => (
              <span key={unit} />
            ))}
          </div>
          <span>
            {units === null ? "Set during training" : units + " units"}
          </span>
          <small>{detail}</small>
        </div>
      ),
    },
  }));
  const edges: Edge[] = nodes.slice(1).map((node, index) => ({
    id: node.id,
    source: String(index),
    target: node.id,
    selectable: false,
    type: "straight",
  }));
  const matrix = weights?.[selected];
  const selectedLayer = topology[selected + 1];
  const incomingUnits = topology[selected]?.units;
  const selectionEditable = selected >= 0 && selected < layers.length;

  return (
    <div className="neural-architecture">
      <div className="neural-toolbar">
        <span>
          {parameters.toLocaleString()} {outputs === null ? "known " : ""}
          parameters
        </span>
        {editable && (
          <div className="neural-layer-actions">
            <button
              type="button"
              className="button secondary small"
              disabled={layers.length >= 8}
              onClick={onAdd}
            >
              Add layer
            </button>
            <button
              type="button"
              className="button secondary small"
              disabled={!selectionEditable || selected === 0}
              onClick={() => onMove(-1)}
            >
              Move earlier
            </button>
            <button
              type="button"
              className="button secondary small"
              disabled={!selectionEditable || selected === layers.length - 1}
              onClick={() => onMove(1)}
            >
              Move later
            </button>
            <button
              type="button"
              className="button secondary small"
              disabled={!selectionEditable || layers.length === 1}
              onClick={onRemove}
            >
              Remove layer
            </button>
          </div>
        )}
      </div>
      <div className="neural-graph" aria-label="Network architecture">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          nodesDraggable={false}
          nodesConnectable={false}
          deleteKeyCode={null}
          onNodeClick={(_, node) => onSelect(Number(node.id) - 1)}
        >
          <Background gap={20} size={1} color="var(--line2)" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      <div className="neural-node-list" aria-label="Select a layer">
        {topology.map(({ label }, index) => (
          <button
            key={label}
            type="button"
            className="button secondary small"
            aria-pressed={selected === index - 1}
            onClick={() => onSelect(index - 1)}
          >
            {label}
          </button>
        ))}
      </div>
      {incomingUnits != null && selectedLayer?.units != null && (
        <small>
          {selectedLayer.label} · {incomingUnits} inputs × {selectedLayer.units}{" "}
          units · {((incomingUnits + 1) * selectedLayer.units).toLocaleString()}{" "}
          parameters
        </small>
      )}
      {matrix && selectedLayer && (
        <section className="neural-weights" aria-label="Learned weights">
          <div>
            <strong>{selectedLayer.label} weights</strong>
            <small>
              {matrix.length} output units × {matrix[0]?.length ?? 0} input
              units shown
            </small>
            <small>
              Blue indicates negative weights. Purple indicates positive
              weights.
            </small>
          </div>
          <WeightMap matrix={matrix} />
        </section>
      )}
    </div>
  );
}

function WeightMap({ matrix }: { matrix: number[][] }) {
  const magnitude = Math.max(1e-12, ...matrix.flat().map(Math.abs));
  return (
    <table
      className="neural-weight-map"
      aria-label="Weights by output and input unit"
    >
      <tbody>
        {matrix.map((row, y) => (
          <tr key={y}>
            {row.map((weight, x) => {
              const color = weight < 0 ? "var(--blue)" : "var(--purple)";
              const percent = Math.round((100 * Math.abs(weight)) / magnitude);
              const description = [
                "Output",
                y + 1,
                "input",
                x + 1,
                weight.toPrecision(4),
              ].join(" ");
              return (
                <td
                  key={x}
                  aria-label={description}
                  title={description}
                  style={{
                    backgroundColor:
                      "color-mix(in srgb, " +
                      color +
                      " " +
                      percent +
                      "%, var(--bg))",
                  }}
                />
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
