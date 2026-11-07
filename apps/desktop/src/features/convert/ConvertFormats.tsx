import { Check } from "lucide-react";

const formats = [
  {
    value: "parquet",
    title: "Parquet",
    description: "Compressed analytics",
    mark: "P",
  },
  { value: "csv", title: "CSV", description: "Portable plain text", mark: "C" },
  {
    value: "ipc",
    title: "Arrow IPC",
    description: "Arrow interchange",
    mark: "A",
  },
];

export function ConvertFormats({
  target,
  onTarget,
  compression,
  onCompression,
  partitions,
  onPartitions,
  disabled,
}: {
  target: string;
  onTarget: (value: string) => void;
  compression: string;
  onCompression: (value: string) => void;
  partitions: string;
  onPartitions: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="convert-formats">
      <div
        className="convert-format-choices"
        role="group"
        aria-label="Target format"
      >
        {formats.map((format) => (
          <label
            key={format.value}
            className={`convert-format-choice${target === format.value ? " selected" : ""}`}
          >
            <input
              type="radio"
              name="conversion-format"
              value={format.value}
              checked={target === format.value}
              disabled={disabled}
              onChange={() => onTarget(format.value)}
            />
            <span className="convert-format-mark" aria-hidden="true">
              {format.mark}
            </span>
            <b>{format.title}</b>
            <small>{format.description}</small>
            {target === format.value && (
              <Check
                size={12}
                className="convert-format-check"
                aria-hidden="true"
              />
            )}
          </label>
        ))}
      </div>
      <div className="form-grid">
        <label>
          Compression
          <select
            disabled={disabled || target !== "parquet"}
            value={compression}
            onChange={(event) => onCompression(event.target.value)}
          >
            {["snappy", "zstd", "uncompressed"].map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
        <label>
          Partition by
          <input
            disabled={disabled || target !== "parquet"}
            placeholder="e.g. year, region"
            value={partitions}
            onChange={(event) => onPartitions(event.target.value)}
          />
        </label>
      </div>
      <p className="convert-hint">
        {target === "parquet"
          ? "Partitions are optional. Separate column names with commas."
          : "Compression and partitioning are available for Parquet output."}
      </p>
    </div>
  );
}
