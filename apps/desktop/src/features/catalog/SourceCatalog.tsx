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
};

function CompactSourceCatalog({
  entries,
  sourceStates,
  metadata,
  onExplore,
  onInspect,
  onLocate,
  onRemove,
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
      <p className="project-source-path" title={entry.path}>
        {entry.path}
      </p>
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
        {unavailable && (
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
  entries,
  sourceStates,
  metadata,
  onExplore,
  onInspect,
  onLocate,
  onRemove,
  compact = false,
}: SourceCatalogProps & { compact?: boolean }) {
  if (compact)
    return (
      <CompactSourceCatalog
        entries={entries}
        sourceStates={sourceStates}
        metadata={metadata}
        onExplore={onExplore}
        onInspect={onInspect}
        onLocate={onLocate}
        onRemove={onRemove}
      />
    );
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
            {unavailable && (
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
