import { useId, useState } from "react";
import type { Contract } from "../../shared/native/types";
import { Pager } from "../../shared/ui/Pager";
import { useTableCapacity } from "../../shared/ui/useTableCapacity";

export function QualitySchema({
  contract,
  observed,
  selectedColumn,
  onChange,
}: {
  contract: Contract;
  observed: [string, string][];
  selectedColumn: string | null;
  onChange: (contract: Contract) => void;
}) {
  const [offset, setOffset] = useState(0),
    [name, setName] = useState(""),
    [type, setType] = useState("string"),
    [error, setError] = useState("");
  const typesId = useId();
  const { ref, capacity } = useTableCapacity("expected-schema", 38, 32);
  const entries = Object.entries(contract.schema).filter(
    ([key]) => !selectedColumn || key === selectedColumn,
  );
  const start =
    Math.min(
      Math.floor(offset / capacity),
      Math.max(0, Math.ceil(entries.length / capacity) - 1),
    ) * capacity;
  const add = () => {
    const key = name.trim() || selectedColumn;
    if (!key) {
      setError("Enter a column name.");
      return;
    }
    if (Object.prototype.hasOwnProperty.call(contract.schema, key)) {
      setError("This expected column already exists. Edit its type below.");
      return;
    }
    onChange({ ...contract, schema: { ...contract.schema, [key]: type } });
    setName("");
    setError("");
  };
  return (
    <div className="quality-schema-editor">
      <div className="quality-schema-add">
        <label>
          Column
          <input
            value={name}
            placeholder={selectedColumn || "Column name"}
            onChange={(event) => {
              setName(event.target.value);
              setError("");
            }}
          />
        </label>
        <label>
          Expected type
          <input
            value={type}
            list={typesId}
            onChange={(event) => setType(event.target.value)}
          />
        </label>
        <button
          className="button secondary small"
          disabled={!type.trim()}
          onClick={add}
        >
          Add expected column
        </button>
      </div>
      <datalist id={typesId}>
        {["string", "int64", "float64", "boolean", "date"].map((value) => (
          <option value={value} key={value} />
        ))}
      </datalist>
      {error && <p role="alert">{error}</p>}
      <div className="bounded-table" ref={ref}>
        <table aria-label="Expected schema">
          <thead>
            <tr>
              <th>Column</th>
              <th>Expected</th>
              <th>Observed</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {entries.slice(start, start + capacity).map(([key, value]) => (
              <tr key={key}>
                <td>{key}</td>
                <td>
                  <input
                    aria-label={`Expected type for ${key}`}
                    list={typesId}
                    value={value}
                    onChange={(event) =>
                      onChange({
                        ...contract,
                        schema: {
                          ...contract.schema,
                          [key]: event.target.value,
                        },
                      })
                    }
                  />
                </td>
                <td>
                  {observed.find(([name]) => name === key)?.[1] ??
                    "Not observed"}
                </td>
                <td>
                  <button
                    className="quality-text-button quality-remove"
                    aria-label={`Remove expected column ${key}`}
                    onClick={() =>
                      onChange({
                        ...contract,
                        schema: Object.fromEntries(
                          Object.entries(contract.schema).filter(
                            ([name]) => name !== key,
                          ),
                        ),
                      })
                    }
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!entries.length && (
          <p className="bounded-empty">No expected columns in this view.</p>
        )}
      </div>
      <Pager
        label="Expected columns"
        offset={start}
        size={capacity}
        total={entries.length}
        onPage={setOffset}
      />
    </div>
  );
}
