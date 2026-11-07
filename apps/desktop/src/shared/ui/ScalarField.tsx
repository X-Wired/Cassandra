import { useEffect, useState } from "react";
import type { Json } from "../native/types";
import { isJson } from "../native/decode";
import { JsonEditor } from "./JsonEditor";

export function ScalarField({
  value,
  onChange,
  label,
}: {
  value: Json;
  onChange: (value: Json) => void;
  label: string;
}) {
  const kind =
    value === null ? "null" : typeof value === "object" ? "json" : typeof value;
  const [numberDraft, setNumberDraft] = useState(String(value ?? 0));
  useEffect(() => {
    if (typeof value === "number") setNumberDraft(String(value));
  }, [value]);
  return (
    <fieldset>
      <legend>{label}</legend>
      <label>
        Value type
        <select
          value={kind}
          onChange={(e) => {
            switch (e.target.value) {
              case "string":
                onChange("");
                break;
              case "number":
                onChange(0);
                break;
              case "boolean":
                onChange(false);
                break;
              case "null":
                onChange(null);
                break;
            }
          }}
        >
          <option value="string">Text</option>
          <option value="number">Number</option>
          <option value="boolean">Boolean</option>
          <option value="null">Null</option>
          {kind === "json" && <option value="json">Existing JSON value</option>}
        </select>
      </label>
      {typeof value === "string" && (
        <label>
          {label}
          <input value={value} onChange={(e) => onChange(e.target.value)} />
        </label>
      )}
      {typeof value === "number" && (
        <label>
          {label}
          <input
            type="number"
            step="any"
            value={numberDraft}
            onChange={(e) => {
              setNumberDraft(e.target.value);
              const number = Number(e.target.value);
              if (e.target.value !== "" && Number.isFinite(number))
                onChange(number);
            }}
          />
          {numberDraft === "" && (
            <small>Enter a number; the last valid value remains active.</small>
          )}
        </label>
      )}
      {typeof value === "boolean" && (
        <label>
          <input
            type="checkbox"
            checked={value}
            onChange={(e) => onChange(e.target.checked)}
          />
          {label}: {value ? "true" : "false"}
        </label>
      )}
      {kind === "json" && (
        <JsonEditor
          value={value}
          validate={isJson}
          onApply={onChange}
          label={label}
        />
      )}
    </fieldset>
  );
}
