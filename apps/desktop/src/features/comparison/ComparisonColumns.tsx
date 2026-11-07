import { useState } from "react";
import type {
  ColumnComparison,
  ComparisonReport,
} from "../../shared/native/types";
import { Pager } from "../../shared/ui/Pager";
import { useTableCapacity } from "../../shared/ui/useTableCapacity";
import { WorkflowTable } from "../../shared/ui/WorkflowPaging";
import { columnChange, pair, schemaRows } from "./comparisonModel";

export function ComparisonColumns({
  report,
  selected,
  onSelect,
}: {
  report: ComparisonReport | null;
  selected: string;
  onSelect: (name: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [offset, setOffset] = useState(0);
  const { ref, capacity } = useTableCapacity("comparison-columns", 45, 0);
  const columns = (report?.columns ?? []).filter(
    (column) =>
      column.name.toLowerCase().includes(query.toLowerCase()) &&
      (filter === "all" || columnChange(column) !== "No observed change"),
  );
  const start =
    Math.min(
      Math.floor(offset / capacity),
      Math.max(0, Math.ceil(columns.length / capacity) - 1),
    ) * capacity;
  return (
    <section
      className="comparison-panel comparison-column-panel"
      aria-label="Compared columns"
    >
      <header>
        <div>
          <span className="comparison-eyebrow">03 · Find the change</span>
          <h2>
            Columns <small>{report?.columns.length ?? 0}</small>
          </h2>
        </div>
      </header>
      <div className="comparison-column-controls">
        <input
          aria-label="Search compared columns"
          placeholder="Find a column…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOffset(0);
          }}
        />
        <select
          aria-label="Column filter"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setOffset(0);
          }}
        >
          <option value="all">All columns</option>
          <option value="changed">Observed differences</option>
        </select>
      </div>
      <div className="comparison-column-viewport" ref={ref}>
        <ul className="comparison-column-list">
          {columns.slice(start, start + capacity).map((column) => (
            <ColumnRow
              key={column.name}
              column={column}
              selected={selected === column.name}
              onSelect={onSelect}
            />
          ))}
        </ul>
        {!columns.length && (
          <p className="comparison-empty">
            {report
              ? "No columns match this view."
              : "Compare two versions to explore column differences."}
          </p>
        )}
      </div>
      <Pager
        label="Compared columns"
        offset={start}
        size={capacity}
        total={columns.length}
        onPage={setOffset}
      />
    </section>
  );
}

function ColumnRow({
  column,
  selected,
  onSelect,
}: {
  column: ColumnComparison;
  selected: boolean;
  onSelect: (name: string) => void;
}) {
  const change = columnChange(column);
  return (
    <li>
      <button
        aria-pressed={selected}
        onClick={() => onSelect(column.name)}
        title={`${column.name} · ${change}`}
      >
        <span>
          <b>{column.name}</b>
          <small>
            {column.left?.data_type ?? "—"} → {column.right?.data_type ?? "—"}
          </small>
        </span>
        <span>
          <em
            className={
              change === "No observed change" ? "unchanged" : "changed"
            }
          >
            {change}
          </em>
          <small>
            Nulls {pair(column.left?.null_count, column.right?.null_count)}
          </small>
        </span>
      </button>
    </li>
  );
}

export function ComparisonSchema({
  report,
  onSelect,
}: {
  report: ComparisonReport | null;
  onSelect: (name: string) => void;
}) {
  const rows = report ? schemaRows(report) : [];
  return (
    <section
      className="comparison-panel comparison-schema-panel"
      aria-label="Schema comparison"
    >
      <header>
        <h2>Schema</h2>
        <span>
          {report
            ? report.schema_drift.is_drifted
              ? `${rows.length} structural changes`
              : "Schema matches"
            : "Structure at a glance"}
        </span>
      </header>
      {rows.length ? (
        <WorkflowTable
          label="Schema changes"
          headings={["Column", "Change", "Reference", "Current"]}
          rows={rows.map((row) => [
            <button
              className="comparison-schema-link"
              onClick={() => onSelect(row.name)}
              aria-label={`Inspect schema change for ${row.name}`}
              title={row.name}
            >
              {row.name}
            </button>,
            row.change,
            row.left,
            row.right,
          ])}
        />
      ) : (
        <p className="comparison-empty">
          {report
            ? "No added, removed or retyped columns."
            : "Added, removed and retyped columns will appear here."}
        </p>
      )}
    </section>
  );
}
