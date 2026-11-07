import { chooseDirectory } from "../native/commands";
import type { Capabilities, ExecutionOptions } from "../native/types";
export function ExecutionControls({
  options,
  onChange,
  capabilities,
  onError,
  embedded = false,
}: {
  options: ExecutionOptions;
  onChange: (value: ExecutionOptions) => void;
  capabilities: Capabilities | null;
  onError: (error: unknown) => void;
  embedded?: boolean;
}) {
  const controls = (
    <>
      <div className="form-grid">
        <label>
          Execution mode
          <select
            value={options.mode}
            onChange={(e) => {
              const mode = e.target.value;
              if (mode === "auto" || mode === "in_memory" || mode === "chunked")
                onChange({ ...options, mode });
            }}
          >
            <option>auto</option>
            <option>in_memory</option>
            <option>chunked</option>
          </select>
        </label>
        <label>
          Batch rows
          <input
            type="number"
            min="1"
            step="1"
            value={options.batch_rows}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isSafeInteger(n) && n > 0)
                onChange({ ...options, batch_rows: n });
            }}
          />
        </label>
        <button
          className="path-select"
          title={options.temp_dir ?? "System temporary directory"}
          onClick={() => {
            void chooseDirectory("Choose temporary parent directory")
              .then((path) => {
                if (path) onChange({ ...options, temp_dir: path });
              })
              .catch(onError);
          }}
        >
          {options.temp_dir || "System temporary directory"}
        </button>
        <button
          className="button secondary"
          onClick={() => onChange({ ...options, temp_dir: null })}
        >
          Use system temporary directory
        </button>
      </div>
      {capabilities && (
        <p>
          Memory budget:{" "}
          {(capabilities.limits.memory_bytes / 1024 / 1024).toFixed(0)} MiB ·
          Temporary budget:{" "}
          {(capabilities.limits.temp_bytes / 1024 / 1024 / 1024).toFixed(1)} GiB
          · {capabilities.cancellation}
        </p>
      )}
    </>
  );
  return embedded ? (
    controls
  ) : (
    <details className="panel workspace-panel">
      <summary>
        Execution settings · {options.mode} ·{" "}
        {options.batch_rows.toLocaleString()} rows per batch
      </summary>
      {controls}
    </details>
  );
}
