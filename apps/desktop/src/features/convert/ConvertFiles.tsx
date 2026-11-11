import { ArrowDownToLine, ChevronRight, FolderOpen } from "lucide-react";
import type { ReactNode } from "react";

export function ConvertFiles({
  input,
  output,
  directory,
  partitioned,
  onDirectory,
  onInput,
  onOutput,
  disabled,
  catalogPicker,
}: {
  input: string;
  output: string;
  directory: boolean;
  partitioned: boolean;
  onDirectory: (value: boolean) => void;
  onInput: () => void;
  onOutput: () => void;
  disabled: boolean;
  catalogPicker?: ReactNode;
}) {
  return (
    <div className="convert-files">
      <div className="convert-directory">
        <div>
          <b>Convert a directory</b>
          <small>Include supported files in subfolders.</small>
        </div>
        <button
          role="switch"
          aria-label="Convert a directory"
          aria-checked={directory}
          className={`switch ${directory ? "on" : ""}`}
          disabled={disabled}
          onClick={() => onDirectory(!directory)}
        >
          <span />
        </button>
      </div>
      {!directory && catalogPicker}
      <div className="convert-paths">
        <div>
          <span className="convert-field-label">
            Input {directory ? "folder" : "file"}
          </span>
          <button
            className="path-select"
            aria-label={`Choose input ${directory ? "folder" : "file"}`}
            title={input || "Choose a source"}
            onClick={onInput}
            disabled={disabled}
          >
            <FolderOpen size={15} />
            <span>
              {input || `Choose ${directory ? "folder" : "data file"}`}
            </span>
            <ChevronRight size={14} />
          </button>
        </div>
        <div>
          <span className="convert-field-label">
            Output {directory || partitioned ? "folder" : "file"}
          </span>
          <button
            className="path-select"
            aria-label={`Choose output ${directory || partitioned ? "folder" : "file"}`}
            title={output || "Choose a destination"}
            onClick={onOutput}
            disabled={disabled}
          >
            <ArrowDownToLine size={15} />
            <span>
              {output ||
                `Choose output ${directory || partitioned ? "folder" : "file"}`}
            </span>
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
      <p className="convert-hint">
        {directory
          ? "Relative source paths are preserved in the output folder."
          : partitioned
            ? "Partitioned Parquet writes to a dedicated output folder."
            : "Files are read and written directly on this device."}
      </p>
    </div>
  );
}
