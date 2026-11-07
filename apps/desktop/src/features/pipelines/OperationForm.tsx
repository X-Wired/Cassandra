import type { PipelineOp } from "../../shared/native/types";
import { isOperation } from "../../shared/native/decode";
import { ScalarField } from "../../shared/ui/ScalarField";
import { JsonEditor } from "../../shared/ui/JsonEditor";
import { splitColumns } from "./pipelineModel";

export function OperationForm({
  operation,
  onChange,
}: {
  operation: PipelineOp;
  onChange: (value: PipelineOp) => void;
}) {
  return (
    <div className="workflow-editor-switch">
      <div className="form-grid workflow-editor-fields">
        {"column" in operation && (
          <label>
            Column
            <input
              value={operation.column}
              onChange={(e) =>
                onChange({ ...operation, column: e.target.value })
              }
            />
          </label>
        )}
        {operation.action === "filter" && (
          <>
            <label>
              Operator
              <select
                value={operation.op}
                onChange={(e) => onChange({ ...operation, op: e.target.value })}
              >
                {[
                  ["eq", "Equals"],
                  ["ne", "Does not equal"],
                  ["gt", "Greater than"],
                  ["gte", "Greater than or equal to"],
                  ["lt", "Less than"],
                  ["lte", "Less than or equal to"],
                ].map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <ScalarField
              value={operation.value}
              onChange={(value) => onChange({ ...operation, value })}
              label="Filter value"
            />
          </>
        )}
        {operation.action === "cast" && (
          <label>
            Target type
            <input
              list="cast-types"
              value={operation.to}
              onChange={(e) => onChange({ ...operation, to: e.target.value })}
            />
            <datalist id="cast-types">
              {["string", "float64", "int64", "boolean"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </datalist>
          </label>
        )}
        {operation.action === "derive" && (
          <label>
            SQL expression
            <input
              value={operation.expression}
              onChange={(e) =>
                onChange({ ...operation, expression: e.target.value })
              }
            />
          </label>
        )}
        {operation.action === "impute" && (
          <>
            <label>
              Strategy
              <select
                value={operation.strategy}
                onChange={(e) =>
                  onChange({ ...operation, strategy: e.target.value })
                }
              >
                {["mean", "median", "mode", "constant"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            {operation.strategy === "constant" && (
              <ScalarField
                value={operation.value ?? null}
                onChange={(value) => onChange({ ...operation, value })}
                label="Constant"
              />
            )}
          </>
        )}
        {operation.action === "winsorize" && (
          <>
            <label>
              Lower quantile
              <input
                type="number"
                step="0.01"
                min="0"
                max="1"
                value={operation.lower ?? 0.01}
                onChange={(e) => {
                  if (e.target.value)
                    onChange({ ...operation, lower: Number(e.target.value) });
                }}
              />
            </label>
            <label>
              Upper quantile
              <input
                type="number"
                step="0.01"
                min="0"
                max="1"
                value={operation.upper ?? 0.99}
                onChange={(e) => {
                  if (e.target.value)
                    onChange({ ...operation, upper: Number(e.target.value) });
                }}
              />
            </label>
          </>
        )}
        {(operation.action === "drop_nulls" ||
          operation.action === "drop_duplicates") && (
          <label>
            Columns (comma separated; empty means all)
            <input
              value={operation.columns?.join(", ") ?? ""}
              onChange={(e) =>
                onChange({
                  ...operation,
                  columns: splitColumns(e.target.value),
                })
              }
            />
          </label>
        )}
        {operation.action === "limit" && (
          <label>
            Rows
            <input
              type="number"
              min="0"
              step="1"
              value={operation.n}
              onChange={(e) => {
                if (e.target.value)
                  onChange({ ...operation, n: Number(e.target.value) });
              }}
            />
          </label>
        )}
      </div>
      <details>
        <summary>Operation JSON</summary>
        <JsonEditor
          value={operation}
          validate={isOperation}
          onApply={onChange}
        />
      </details>
    </div>
  );
}
