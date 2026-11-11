import { useState } from "react";
import { Database, Play, RefreshCw, Search, Trash2 } from "lucide-react";
import type { CatalogEntry } from "../../shared/native/types";
import { PageItems } from "../../shared/ui/WorkflowPaging";
import { WorkflowTable } from "../../shared/ui/WorkflowPaging";

type SourceCatalogProps = {
  entries: CatalogEntry[];
  sourceStates: Record<string, string>;
  metadata: Record<string, [string, string][]>;
  onExplore: (entry: CatalogEntry) => void;
  onInspect: (entry: CatalogEntry, refresh?: boolean) => void;
  onLocate: (entry: CatalogEntry) => void;
  onRemove: (entry: CatalogEntry) => void;
  onRefreshDatabase?: (entry: CatalogEntry) => void;
  databaseLastRead?: Record<string, number>;
};

function CompactSourceCatalog({
  entries,
  sourceStates,
  metadata,
  onExplore,
  onInspect,
  onLocate,
  onRemove,
  onRefreshDatabase,
  databaseLastRead,
}: SourceCatalogProps) {
  const [selected, setSelected] = useState("");
  const entry = entries.find((entry) => entry.id === selected) ?? entries[0];
  if (!entry)
    return (
      <div className="project-source-empty">
        <Database size={26} />
        <p>Your datasets will appear here.</p>
        <small>Add files or drop a folder to get started.</small>
      </div>
    );
  const status = sourceStates[entry.id] ?? "available";
  const unavailable = status === "changed" || status === "missing";
  const columns = metadata[entry.path];
  const origin = entry.database;
  const sourceLabel = origin
    ? [
        origin.connection.engine === "postgres"
          ? `${origin.connection.host}:${origin.connection.port}`
          : origin.connection.path,
        origin.table.database,
        origin.table.schema,
        origin.table.table,
      ].join(" · ")
    : entry.path;
  const lastRead = databaseLastRead?.[entry.id];
  return (
    <section className="project-source-catalog" aria-label="Project sources">
      <div className="project-source-picker">
        <label>
          Dataset · {entries.length}
          <select
            aria-label="Project dataset"
            value={entry.id}
            onChange={(event) => setSelected(event.target.value)}
          >
            {entries.map((source) => (
              <option key={source.id} value={source.id}>
                {source.alias}
              </option>
            ))}
          </select>
        </label>
        <span className="project-source-status" data-status={status}>
          {status}
        </span>
      </div>
      <p className="project-source-path" title={sourceLabel}>
        {sourceLabel}
      </p>
      {origin && (
        <small className="project-database-origin">
          {origin.connected ? "Connected" : "Local copy"}
          {lastRead !== undefined &&
            ` · Last read ${new Date(lastRead).toLocaleString()}`}
        </small>
      )}
      <div className="project-source-actions">
        <button
          className="button secondary small"
          disabled={unavailable}
          aria-label={`Explore ${entry.alias}`}
          onClick={() => onExplore(entry)}
        >
          <Play size={12} /> Explore
        </button>
        <button
          className="button secondary small"
          aria-label={`Inspect schema ${entry.alias}`}
          onClick={() => onInspect(entry)}
        >
          <Search size={12} /> Schema
        </button>
        {entry.database?.connected && onRefreshDatabase && (
          <button
            className="button secondary small"
            onClick={() => onRefreshDatabase(entry)}
          >
            <RefreshCw size={12} /> Refresh table
          </button>
        )}
        {unavailable && !entry.database && (
          <>
            <button
              className="button secondary small"
              onClick={() => onInspect(entry, true)}
            >
              <RefreshCw size={12} /> Refresh source
            </button>
            <button
              className="button secondary small"
              onClick={() => onLocate(entry)}
            >
              Locate
            </button>
          </>
        )}
        <button
          className="project-icon-button"
          aria-label={`Remove ${entry.alias}`}
          title="Remove source"
          onClick={() => onRemove(entry)}
        >
          <Trash2 size={14} />
        </button>
      </div>
      {columns ? (
        <WorkflowTable
          key={entry.id}
          label="Source columns"
          headings={["Column", "Type"]}
          rows={columns}
        />
      ) : (
        <div className="project-schema-empty">
          <p>Inspect this source to see its columns.</p>
          <small>Schema pages stay within this panel.</small>
        </div>
      )}
    </section>
  );
}

export function SourceCatalog({
  compact = false,
  ...props
}: SourceCatalogProps & { compact?: boolean }) {
  if (compact) return <CompactSourceCatalog {...props} />;
  const {
    entries,
    sourceStates,
    metadata,
    onExplore,
    onInspect,
    onLocate,
    onRemove,
  } = props;
  if (!entries.length) return null;
  return (
    <PageItems
      items={entries}
      label="Data sources"
      size={4}
      render={(entry) => {
        const status = sourceStates[entry.id] ?? "available";
        const unavailable = status === "changed" || status === "missing";
        return (
          <div className="catalog-row" key={entry.id}>
            <button
              className="button secondary small"
              aria-label={`Explore ${entry.alias}`}
              disabled={unavailable}
              onClick={() => onExplore(entry)}
            >
              {entry.alias}
            </button>
            <span title={entry.path}>{entry.path}</span>
            <small>{status}</small>
            {unavailable && !entry.database && (
              <>
                <button onClick={() => onInspect(entry, true)}>
                  Refresh source
                </button>
                <button onClick={() => onLocate(entry)}>Locate</button>
              </>
            )}
            <button
              aria-label={`Remove ${entry.alias}`}
              onClick={() => onRemove(entry)}
            >
              Remove
            </button>
            <details>
              <summary>Schema</summary>
              {metadata[entry.path]?.map(([name, type]) => (
                <div key={name}>
                  <code>
                    {name}: {type}
                  </code>
                </div>
              )) ?? (
                <button onClick={() => onInspect(entry)}>Inspect schema</button>
              )}
            </details>
          </div>
        );
      }}
    />
  );
}
