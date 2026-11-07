import type { Rule } from "../../shared/native/types";
import { isRule } from "../../shared/native/decode";
import { PageItems } from "../../shared/ui/WorkflowPaging";
import { ScalarField } from "../../shared/ui/ScalarField";
import { JsonEditor } from "../../shared/ui/JsonEditor";
import { useId } from "react";
export function QualityRuleForm({
  rule,
  onChange,
  columns = [],
}: {
  rule: Rule;
  onChange: (rule: Rule) => void;
  columns?: string[];
}) {
  const columnsId = useId();
  return (
    <div className="workflow-editor-switch">
      <datalist id={columnsId}>
        {columns.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <div className="form-grid workflow-editor-fields">
        {"column" in rule && (
          <label>
            Column
            <input
              list={columnsId}
              value={rule.column}
              onChange={(e) =>
                onChange({
                  ...rule,
                  column: e.target.value,
                })
              }
            />
          </label>
        )}
        {"value" in rule && (
          <label>
            Value
            <input
              type="number"
              step="any"
              value={rule.value}
              onChange={(e) => {
                if (e.target.value)
                  onChange({
                    ...rule,
                    value: Number(e.target.value),
                  });
              }}
            />
          </label>
        )}
        {rule.type === "regex" && (
          <label>
            Pattern
            <input
              value={rule.pattern}
              onChange={(e) =>
                onChange({
                  ...rule,
                  pattern: e.target.value,
                })
              }
            />
          </label>
        )}
        {rule.type === "allowed_set" && (
          <div>
            <PageItems
              items={rule.values}
              label="Allowed values"
              render={(value, i) => (
                <div key={i}>
                  <ScalarField
                    value={value}
                    onChange={(next) =>
                      onChange({
                        ...rule,
                        values: rule.values.map((v, j) => (i === j ? next : v)),
                      })
                    }
                    label={`Allowed value ${i + 1}`}
                  />
                  <button
                    onClick={() =>
                      onChange({
                        ...rule,
                        values: rule.values.filter((_, j) => i !== j),
                      })
                    }
                  >
                    Remove value
                  </button>
                </div>
              )}
            />
            <button
              className="button secondary"
              onClick={() =>
                onChange({
                  ...rule,
                  values: [...rule.values, ""],
                })
              }
            >
              Add allowed value
            </button>
          </div>
        )}
        {rule.type === "row_count" &&
          (["min", "max"] as const).map((key) => (
            <label key={key}>
              {key}
              <input
                type="number"
                min="0"
                step="1"
                value={rule[key] ?? ""}
                onChange={(e) =>
                  onChange({
                    ...rule,
                    [key]:
                      e.target.value === "" ? null : Number(e.target.value),
                  })
                }
              />
            </label>
          ))}
      </div>
      {rule.type === "allowed_set" && (
        <details>
          <summary>Rule JSON</summary>
          <JsonEditor
            value={rule}
            onApply={(next) => onChange(next)}
            validate={isRule}
          />
        </details>
      )}
    </div>
  );
}
