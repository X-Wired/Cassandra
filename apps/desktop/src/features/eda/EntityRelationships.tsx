import { useState } from "react";
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import type { SchemaGraph, SqlDocument } from "../../shared/native/types";
import "./entityRelationships.css";

export type SqlSchemaState =
  | { status: "idle" }
  | { status: "loading" | "error"; id: string; message: string }
  | { status: "ready"; id: string; graph: SchemaGraph };

export function EntityRelationships({
  documents,
  activeId,
  state,
  onSelect,
}: {
  documents: SqlDocument[];
  activeId: string;
  state: SqlSchemaState;
  onSelect: (id: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [focused, setFocused] = useState("");
  const [page, setPage] = useState(0);
  const graph =
    state.status === "ready" && state.id === activeId ? state.graph : null;
  const tables = graph?.tables ?? [];
  const relations = graph?.foreign_keys ?? [];
  const matches = tables.filter((table) =>
    table.name.toLowerCase().includes(filter.toLowerCase()),
  );
  const selected = tables.find((table) => table.id === focused) ?? matches[0];
  const neighborhood = new Set(
    relations
      .filter(
        (key) =>
          key.resolved &&
          (key.source === selected?.id || key.target === selected?.id),
      )
      .map((key) => (key.source === selected?.id ? key.target : key.source)),
  );
  const visible =
    tables.length <= 24 && !focused
      ? tables
      : selected
        ? [
            selected,
            ...tables
              .filter(
                (table) =>
                  table.id !== selected.id && neighborhood.has(table.id),
              )
              .slice(0, 23),
          ]
        : [];
  const visibleIds = new Set(visible.map((table) => table.id));
  const nodes: Node[] = visible.map((table, index) => {
    const foreign = new Set(
      relations
        .filter((key) => key.source === table.id)
        .flatMap((key) => key.columns),
    );
    return {
      id: table.id,
      position: { x: (index % 4) * 258, y: Math.floor(index / 4) * 245 },
      data: {
        label: (
          <div className="schema-table-node">
            <strong title={table.name}>{table.name}</strong>
            {table.columns.slice(0, 7).map((column) => (
              <div key={column.name} title={column.data_type}>
                {table.primary_key.includes(column.name) && <small>PK </small>}
                {foreign.has(column.name) && <small>FK </small>}
                {column.name}
              </div>
            ))}
            {table.columns.length > 7 && (
              <small>+{table.columns.length - 7} columns</small>
            )}
          </div>
        ),
      },
      ariaLabel: table.name,
    };
  });
  const edges: Edge[] = relations.flatMap((key, index) =>
    key.resolved && visibleIds.has(key.source) && visibleIds.has(key.target)
      ? [
          {
            id: String(index),
            source: key.source,
            target: key.target,
            label: key.columns.join(", "),
            markerEnd: { type: MarkerType.ArrowClosed },
          },
        ]
      : [],
  );

  return (
    <div className="entity-relationships">
      <div className="schema-document-actions">
        <label>
          SQL document
          <select
            value={activeId}
            onChange={(event) => {
              setFocused("");
              setFilter("");
              setPage(0);
              onSelect(event.target.value);
            }}
          >
            {!activeId && <option value="">Select a SQL document</option>}
            {documents.map((document) => (
              <option value={document.id} key={document.id}>
                {document.path}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button secondary small"
          disabled={!activeId || state.status === "loading"}
          onClick={() => onSelect(activeId)}
        >
          Reload diagram
        </button>
      </div>
      {!documents.length && (
        <p>Add a .sql file from Project data to view its schema.</p>
      )}
      {(state.status === "loading" || state.status === "error") &&
        state.id === activeId && (
          <p role={state.status === "error" ? "alert" : "status"}>
            {state.message}
          </p>
        )}
      {graph && graph.warnings.length > 0 && (
        <details className="schema-warnings">
          <summary>{graph.warnings.length} schema notices</summary>
          <ul>
            {graph.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      )}
      {graph && tables.length > 0 && (
        <div className="schema-graph-workspace">
          <aside aria-label="Schema tables">
            <label>
              Find table
              <input
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value);
                  setFocused("");
                  setPage(0);
                }}
              />
            </label>
            {matches.slice(page * 10, page * 10 + 10).map((table) => (
              <button
                key={table.id}
                className="button secondary small"
                aria-pressed={selected?.id === table.id}
                title={table.name}
                onClick={() => setFocused(table.id)}
              >
                {table.name}
              </button>
            ))}
            {matches.length > 10 && (
              <div>
                <button disabled={page === 0} onClick={() => setPage(page - 1)}>
                  Previous
                </button>
                <button
                  disabled={(page + 1) * 10 >= matches.length}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </button>
              </div>
            )}
            {focused && tables.length <= 24 && (
              <button
                className="button secondary small"
                onClick={() => setFocused("")}
              >
                Show all tables
              </button>
            )}
            {selected && (
              <details>
                <summary>Columns in {selected.name}</summary>
                <ul>
                  {selected.columns.map((column) => (
                    <li key={column.name}>
                      {column.name} · {column.data_type}
                      {selected.primary_key.includes(column.name) && " · PK"}
                      {!column.nullable && " · NOT NULL"}
                    </li>
                  ))}
                </ul>
                <ul>
                  {relations
                    .filter((key) => key.source === selected.id)
                    .map((key, i) => (
                      <li key={i}>
                        FK {key.columns.join(", ")} →{" "}
                        {tables.find((table) => table.id === key.target)
                          ?.name ?? key.target}{" "}
                        ({key.referenced_columns.join(", ")})
                      </li>
                    ))}
                </ul>
              </details>
            )}
          </aside>
          <div
            className="schema-graph"
            aria-label="Entity relationship diagram"
          >
            {visible.length < tables.length && (
              <p>
                {visible.length} of {tables.length} tables shown
              </p>
            )}
            <ReactFlow
              key={JSON.stringify([
                activeId,
                ...visible.map((table) => table.id),
              ])}
              nodes={nodes}
              edges={edges}
              fitView
              nodesDraggable={false}
              nodesConnectable={false}
              onNodeClick={(_, node) => setFocused(node.id)}
            >
              <Background />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
        </div>
      )}
    </div>
  );
}
