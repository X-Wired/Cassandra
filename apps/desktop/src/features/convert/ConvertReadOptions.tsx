import type { SourceReadOptions } from "../../shared/native/types";

export function ConvertReadOptions({
  value,
  onChange,
  disabled,
}: {
  value: SourceReadOptions;
  onChange: (value: SourceReadOptions) => void;
  disabled: boolean;
}) {
  return (
    <div className="convert-read-options">
      <div className="form-grid">
        <label>
          Excel sheet
          <input
            disabled={disabled}
            placeholder="Default sheet"
            value={value.sheet ?? ""}
            onChange={(event) =>
              onChange({ ...value, sheet: event.target.value || null })
            }
          />
        </label>
        <label>
          CSV/TSV separator
          <input
            disabled={disabled}
            maxLength={1}
            placeholder="Auto"
            value={value.separator ?? ""}
            onChange={(event) =>
              onChange({ ...value, separator: event.target.value || null })
            }
          />
        </label>
      </div>
      <label className="convert-checkbox">
        <input
          disabled={disabled}
          type="checkbox"
          checked={value.parse_errors === "tolerant"}
          onChange={(event) =>
            onChange({
              ...value,
              parse_errors: event.target.checked ? "tolerant" : "strict",
            })
          }
        />
        Tolerate parsing errors
      </label>
      <p className="convert-hint">
        {value.parse_errors === "tolerant"
          ? "Values that cannot be parsed may become null. Check the converted data before using it."
          : "Strict parsing stops conversion when a source value cannot be read."}
      </p>
      <div className="convert-info">
        These options apply to conversion inputs. Reports use the selected
        catalog dataset’s read settings.
      </div>
    </div>
  );
}
