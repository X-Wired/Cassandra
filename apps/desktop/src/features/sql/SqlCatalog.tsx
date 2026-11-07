import { useState } from "react";
import { Plus, Table2 } from "lucide-react";
import type { CatalogEntry } from "../../shared/native/types";
import { Pager } from "../../shared/ui/Pager";
import { useTableCapacity } from "../../shared/ui/useTableCapacity";

export type SqlCatalogProps = {
  sources: CatalogEntry[];
  attached: string[];
  onAttached: (ids: string[]) => void;
  schemas: Record<string, [string, string][]>;
  sourceStates: Record<string, string>;
  onInspect: (entry: CatalogEntry) => void;
  onRefresh: (entry: CatalogEntry) => void;
  onLocate: (entry: CatalogEntry) => void;
  onRemove: (entry: CatalogEntry) => void;
};

export const sqlIdentifier = (value: string) =>
  `"${value.replace(/"/g, '""')}"`;

export function SqlCatalog({
  sources,
  attached,
  onAttached,
  schemas,
  sourceStates,
  onInspect,
  onRefresh,
  onLocate,
  onRemove,
  onInsert,
}: SqlCatalogProps & { onInsert: (fragment: string) => void }) {
  const [selected, setSelected] = useState("");
  const [offset, setOffset] = useState(0);
  const source = sources.find((entry) => entry.id === selected) ?? sources[0];
  const { ref, capacity } = useTableCapacity(source?.id);
  const columns = source ? schemas[source.path] : undefined;
  const start = Math.min(offset, Math.max(0, (columns?.length ?? 0) - 1));
  const state = source ? (sourceStates[source.id] ?? "available") : "";
  const needsRefresh = state === "changed" || state === "missing";
  return (
    <div className="sql-catalog">
      {!source ? (
        <div className="sql-empty">
          <Table2 size={22} />
          <p>Open a dataset to register a table.</p>
          <small>Local paths can also be used in FROM.</small>
        </div>
      ) : (
        <>
          <label className="sql-select">
            <span>Catalog table · {attached.length} attached</span>
            <select
              aria-label="Catalog table"
              value={source.id}
              onChange={(event) => {
                setSelected(event.target.value);
                setOffset(0);
              }}
            >
              {sources.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.alias}
                  {attached.includes(entry.id) ? " · attached" : ""}
                </option>
              ))}
            </select>
          </label>
          <p className="sql-source-path" title={source.path}>
            {source.path}
          </p>
          <div className="sql-source-status">
            <label>
              <input
                aria-label={`Attach ${source.alias}`}
                type="checkbox"
                checked={attached.includes(source.id)}
                disabled={needsRefresh && !attached.includes(source.id)}
                onChange={(event) =>
                  onAttached(
                    event.target.checked
                      ? [...attached, source.id]
                      : attached.filter((id) => id !== source.id),
                  )
                }
              />
              Attach table
            </label>
            <span className={needsRefresh ? "sql-status-warning" : ""}>
              {state}
            </span>
          </div>
          <div className="sql-catalog-actions">
            <button
              className="button secondary small"
              onClick={() => onInsert(sqlIdentifier(source.alias))}
            >
              <Plus size={12} /> Insert table
            </button>
            <button
              className="sql-text-button"
              aria-label={`Remove ${source.alias}`}
              onClick={() => onRemove(source)}
            >
              Remove
            </button>
          </div>
          {needsRefresh && (
            <div className="sql-catalog-actions">
              <button
                className="button secondary small"
                onClick={() => onRefresh(source)}
              >
                Refresh source
              </button>
              <button
                className="sql-text-button"
                onClick={() => onLocate(source)}
              >
                Locate
              </button>
            </div>
          )}
          <div className="sql-schema-heading">
            <strong>Schema</strong>
            <button
              className="sql-text-button"
              onClick={() => onInspect(source)}
            >
              {columns ? "Refresh schema" : "Inspect schema"}
            </button>
          </div>
          <div className="bounded-table sql-schema-table" ref={ref}>
            <table>
              <thead>
                <tr>
                  <th>Column</th>
                  <th>Type</th>
                  <th aria-label="Insert column" />
                </tr>
              </thead>
              <tbody>
                {columns?.slice(start, start + capacity).map(([name, type]) => (
                  <tr key={name}>
                    <td title={name}>{name}</td>
                    <td title={type}>{type}</td>
                    <td>
                      <button
                        aria-label={`Insert ${source.alias}.${name}`}
                        title={`Insert ${source.alias}.${name}`}
                        onClick={() =>
                          onInsert(
                            `${sqlIdentifier(source.alias)}.${sqlIdentifier(name)}`,
                          )
                        }
                      >
                        <Plus size={12} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!columns?.length && (
              <div className="bounded-empty">
                {columns
                  ? "This table has no columns."
                  : "Inspect this source to load its schema."}
              </div>
            )}
          </div>
          <Pager
            label="Schema columns"
            offset={start}
            size={capacity}
            total={columns?.length ?? 0}
            onPage={setOffset}
          />
        </>
      )}
    </div>
  );
}
