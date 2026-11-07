import { useState } from "react";
import { History, RotateCcw, Trash2 } from "lucide-react";
import type { QueryHistoryEntry } from "../../shared/native/types";
import { Pager } from "../../shared/ui/Pager";

export function SqlHistory({
  history,
  onLoad,
  onClear,
}: {
  history: QueryHistoryEntry[];
  onLoad: (entry: QueryHistoryEntry) => void;
  onClear: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const filtered = history.filter((entry) =>
    `${entry.query} ${entry.tables.join(" ")}`
      .toLowerCase()
      .includes(filter.toLowerCase()),
  );
  const size = 5;
  const start = Math.min(
    offset,
    Math.max(0, Math.ceil(filtered.length / size) - 1) * size,
  );
  return (
    <section className="sql-history" aria-label="Query history">
      <div className="sql-history-heading">
        <h3>
          <History size={14} /> Query history
        </h3>
        <button
          className="sql-icon-button"
          aria-label="Clear query history"
          disabled={!history.length}
          onClick={() => {
            onClear();
            setOffset(0);
          }}
        >
          <Trash2 size={14} />
        </button>
      </div>
      <label className="sql-select">
        Search queries
        <input
          type="search"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setOffset(0);
          }}
        />
      </label>
      <p className="sql-history-hint">
        Last 100 attempts. Load a query to edit and run it again.
      </p>
      <div className="sql-history-list">
        {!filtered.length && (
          <p>
            {history.length
              ? "No matching queries."
              : "Run a query to start your history."}
          </p>
        )}
        {filtered.slice(start, start + size).map((entry) => (
          <article className="sql-history-entry" key={entry.id}>
            <div className="sql-history-meta">
              <time dateTime={entry.executed_at}>
                {new Date(entry.executed_at).toLocaleString()}
              </time>
              <span data-status={entry.status}>{entry.status}</span>
            </div>
            <pre title={entry.query}>{entry.query}</pre>
            <small>
              Tables: {entry.tables.join(", ") || "Local paths"}
              {entry.duration_ms !== null
                ? ` · ${(entry.duration_ms / 1000).toFixed(2)} s`
                : ""}
            </small>
            {entry.error && (
              <p className="sql-history-error" title={entry.error}>
                {entry.error}
              </p>
            )}
            <button
              className="button secondary small"
              onClick={() => onLoad(entry)}
            >
              <RotateCcw size={12} /> Load query
            </button>
          </article>
        ))}
      </div>
      <Pager
        label="Query history"
        offset={start}
        size={size}
        total={filtered.length}
        onPage={setOffset}
      />
    </section>
  );
}
