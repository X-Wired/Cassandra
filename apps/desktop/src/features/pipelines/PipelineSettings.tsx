import type {
  CatalogEntry,
  PipelineConfig,
  TableInput,
} from "../../shared/native/types";
import { defaultReadOptions } from "../../shared/native/types";
import { fileName, splitColumns } from "./pipelineModel";

export function SourceSettings({
  source,
  onChange,
  onChoose,
  onRemove,
  canRemove,
  catalog = [],
  sourceStates = {},
}: {
  source: TableInput;
  onChange: (source: TableInput) => void;
  onChoose: () => void;
  onRemove: () => void;
  canRemove: boolean;
  catalog?: CatalogEntry[];
  sourceStates?: Record<string, string>;
}) {
  return (
    <>
      <div className="pipeline-inspector-intro">
        <h3>Source data</h3>
        <p>Your original file stays unchanged.</p>
      </div>
      <label>
        Table name
        <input
          value={source.name}
          onChange={(event) =>
            onChange({ ...source, name: event.target.value })
          }
        />
      </label>
      {!!catalog.length && (
        <label>
          Project CSV source
          <select
            aria-label="Project CSV source"
            value={
              catalog.find((entry) => entry.path === source.path)?.id ?? ""
            }
            onChange={(event) => {
              const entry = catalog.find(
                (value) => value.id === event.target.value,
              );
              if (entry)
                onChange({
                  ...source,
                  path: entry.path,
                  read_options: entry.read_options,
                });
            }}
          >
            <option value="">Choose a loaded CSV</option>
            {catalog
              .filter((entry) => /\.csv$/i.test(entry.path))
              .map((entry) => (
                <option
                  key={entry.id}
                  value={entry.id}
                  disabled={["changed", "missing"].includes(
                    sourceStates[entry.id],
                  )}
                >
                  {entry.alias}
                  {["changed", "missing"].includes(sourceStates[entry.id])
                    ? " (refresh in Overview)"
                    : ""}
                </option>
              ))}
          </select>
        </label>
      )}
      <label>
        Local file
        <button
          className="path-select"
          onClick={onChoose}
          aria-label={source.path ? "Change source file" : "Choose source file"}
          title={source.path || undefined}
        >
          {source.path ? fileName(source.path) : "Choose source file"}
        </button>
      </label>
      {source.path && <small className="pipeline-path">{source.path}</small>}
      <details className="pipeline-advanced">
        <summary>Reading options</summary>
        <div className="pipeline-settings-fields">
          <label>
            Excel sheet
            <input
              value={source.read_options?.sheet ?? ""}
              onChange={(event) =>
                onChange({
                  ...source,
                  read_options: {
                    ...(source.read_options ?? defaultReadOptions()),
                    sheet: event.target.value || null,
                  },
                })
              }
            />
          </label>
          <label>
            Separator
            <input
              maxLength={1}
              placeholder="Auto-detect"
              value={source.read_options?.separator ?? ""}
              onChange={(event) =>
                onChange({
                  ...source,
                  read_options: {
                    ...(source.read_options ?? defaultReadOptions()),
                    separator: event.target.value || null,
                  },
                })
              }
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={source.read_options?.parse_errors === "tolerant"}
              onChange={(event) =>
                onChange({
                  ...source,
                  read_options: {
                    ...(source.read_options ?? defaultReadOptions()),
                    parse_errors: event.target.checked ? "tolerant" : "strict",
                  },
                })
              }
            />
            Tolerate parse errors
          </label>
        </div>
      </details>
      <button
        className="button secondary small pipeline-remove"
        disabled={!canRemove}
        onClick={onRemove}
      >
        Remove source
      </button>
      {!canRemove && (
        <small>
          This source is referenced by imported configuration. Update Advanced
          JSON first.
        </small>
      )}
    </>
  );
}

export function OutputSettings({
  pipeline,
  onChange,
  onChoose,
  onChooseContract,
}: {
  pipeline: PipelineConfig;
  onChange: (pipeline: PipelineConfig) => void;
  onChoose: () => void;
  onChooseContract: () => void;
}) {
  const partitioned = pipeline.sink.partition_by.length > 0;
  return (
    <>
      <div className="pipeline-inspector-intro">
        <h3>Save your result</h3>
        <p>
          Write prepared data to a local Parquet{" "}
          {partitioned ? "folder" : "file"}.
        </p>
      </div>
      <label>
        Destination
        <button
          className="path-select"
          title={pipeline.sink.path || undefined}
          aria-label={`${pipeline.sink.path ? "Change" : "Choose"} output ${partitioned ? "folder" : "file"}`}
          onClick={onChoose}
        >
          {pipeline.sink.path
            ? fileName(pipeline.sink.path)
            : `Choose output ${partitioned ? "folder" : "file"}`}
        </button>
      </label>
      {pipeline.sink.path && (
        <small className="pipeline-path">{pipeline.sink.path}</small>
      )}
      <details className="pipeline-advanced">
        <summary>Storage options</summary>
        <div className="pipeline-settings-fields">
          <label>
            Compression
            <select
              value={pipeline.sink.compression}
              onChange={(event) =>
                onChange({
                  ...pipeline,
                  sink: { ...pipeline.sink, compression: event.target.value },
                })
              }
            >
              {["snappy", "zstd", "uncompressed"].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            Partition columns
            <input
              value={pipeline.sink.partition_by.join(", ")}
              placeholder="Optional, comma separated"
              onChange={(event) =>
                onChange({
                  ...pipeline,
                  sink: {
                    ...pipeline.sink,
                    path:
                      !!splitColumns(event.target.value).length !== partitioned
                        ? ""
                        : pipeline.sink.path,
                    partition_by: splitColumns(event.target.value),
                  },
                })
              }
            />
          </label>
        </div>
      </details>
      <details className="pipeline-advanced">
        <summary>Output quality gate</summary>
        <div className="pipeline-settings-fields">
          <label>
            <input
              type="checkbox"
              checked={!!pipeline.quality}
              onChange={(event) =>
                onChange({
                  ...pipeline,
                  quality: event.target.checked
                    ? { contract: "", mode: "enforce" }
                    : null,
                })
              }
            />
            Validate before publication
          </label>
          {pipeline.quality && (
            <>
              <button
                className="path-select"
                onClick={onChooseContract}
                title={pipeline.quality.contract || undefined}
              >
                {pipeline.quality.contract
                  ? fileName(pipeline.quality.contract)
                  : "Choose contract"}
              </button>
              <label>
                Mode
                <select
                  value={pipeline.quality.mode}
                  onChange={(event) => {
                    const mode = event.target.value;
                    if (mode === "enforce" || mode === "report")
                      onChange({
                        ...pipeline,
                        quality: {
                          contract: pipeline.quality?.contract ?? "",
                          mode,
                        },
                      });
                  }}
                >
                  <option value="enforce">Enforce before saving</option>
                  <option value="report">Report only</option>
                </select>
              </label>
            </>
          )}
        </div>
      </details>
    </>
  );
}
