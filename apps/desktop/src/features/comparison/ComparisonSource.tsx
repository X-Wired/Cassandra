import { useRef } from "react";
import { FileSliders, FolderOpen } from "lucide-react";
import type {
  CatalogEntry,
  ComparisonInput,
  ProjectManifest,
} from "../../shared/native/types";
import { inputKey, inputName, inputPath } from "./comparisonModel";

export function ComparisonSource({
  side,
  value,
  catalog,
  project,
  projectPath,
  disabled,
  choosing,
  sourceStates,
  onChange,
  onChoose,
}: {
  side: "Reference" | "Current";
  value: ComparisonInput | null;
  catalog: CatalogEntry[];
  project: ProjectManifest | null;
  projectPath: string;
  disabled: boolean;
  choosing: boolean;
  sourceStates: Record<string, string>;
  onChange: (input: ComparisonInput | null) => void;
  onChoose: () => void;
}) {
  const readDetails = useRef<HTMLDetailsElement>(null);
  const readSummary = useRef<HTMLElement>(null);
  const choices = [
    ...catalog.map((entry) => ({
      key: `source:${entry.id}`,
      label: entry.alias,
      group: "Catalog",
      input: {
        kind: "source",
        path: entry.path,
        read_options: entry.read_options,
      } as ComparisonInput,
      unavailable: ["changed", "missing"].includes(sourceStates[entry.id]),
    })),
    ...(project?.history ?? [])
      .filter((run) => run.profile && run.sample_file)
      .map(({ run }) => ({
        key: `run:${run.run_id}`,
        label: `${run.workflow} · ${new Date(run.started_unix_ms).toLocaleString()}`,
        group: "Saved profiles",
        input: {
          kind: "saved_run",
          project: projectPath,
          run_id: run.run_id,
        } as ComparisonInput,
        unavailable: false,
      })),
  ];
  const selected = choices.find(
    (choice) => inputKey(choice.input) === inputKey(value),
  );
  return (
    <div
      className={`comparison-source comparison-source-${side.toLowerCase()}`}
    >
      <label>
        {side === "Reference"
          ? "Reference · baseline"
          : "Current · version to review"}
        <select
          aria-label={
            side === "Reference" ? "Reference dataset" : "Current dataset"
          }
          disabled={disabled}
          value={selected?.key ?? (value ? "custom" : "")}
          onChange={(event) =>
            onChange(
              choices.find((choice) => choice.key === event.target.value)
                ?.input ?? null,
            )
          }
        >
          <option value="">Choose a source or saved profile</option>
          {value && !selected && (
            <option value="custom">{inputName(value)}</option>
          )}
          {["Catalog", "Saved profiles"].map((group) => (
            <optgroup key={group} label={group}>
              {choices
                .filter((choice) => choice.group === group)
                .map((choice) => (
                  <option
                    key={choice.key}
                    value={choice.key}
                    disabled={choice.unavailable}
                  >
                    {choice.label}
                    {choice.unavailable ? " (refresh in Overview)" : ""}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      </label>
      <button
        className="button secondary small"
        disabled={disabled}
        onClick={onChoose}
        aria-label={`Choose ${side.toLowerCase()} file`}
      >
        <FolderOpen size={13} />
        {choosing ? "Choosing…" : "Choose file"}
      </button>
      <span
        className="comparison-source-path"
        title={value ? inputPath(value) : undefined}
      >
        {value
          ? inputPath(value)
          : "Local file, catalog source or saved profile"}
      </span>
      {value?.kind === "source" && (
        <details
          className="comparison-read-options"
          ref={readDetails}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              if (readDetails.current) readDetails.current.open = false;
              readSummary.current?.focus();
            }
          }}
        >
          <summary ref={readSummary}>
            <FileSliders size={12} /> Read options
          </summary>
          <fieldset disabled={disabled}>
            <legend>{side} read options</legend>
            <label>
              Excel sheet
              <input
                value={value.read_options.sheet ?? ""}
                placeholder="Default sheet"
                onChange={(event) =>
                  onChange({
                    ...value,
                    read_options: {
                      ...value.read_options,
                      sheet: event.target.value || null,
                    },
                  })
                }
              />
            </label>
            <label>
              CSV/TSV separator
              <input
                maxLength={1}
                placeholder="Auto"
                value={value.read_options.separator ?? ""}
                onChange={(event) =>
                  onChange({
                    ...value,
                    read_options: {
                      ...value.read_options,
                      separator: event.target.value || null,
                    },
                  })
                }
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={value.read_options.parse_errors === "tolerant"}
                onChange={(event) =>
                  onChange({
                    ...value,
                    read_options: {
                      ...value.read_options,
                      parse_errors: event.target.checked
                        ? "tolerant"
                        : "strict",
                    },
                  })
                }
              />
              Tolerate parsing errors
            </label>
          </fieldset>
        </details>
      )}
    </div>
  );
}
