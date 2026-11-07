import { useState } from "react";
import type { DataPreview, RuleResult } from "../../shared/native/types";
import { Pager } from "../../shared/ui/Pager";
import { useTableCapacity } from "../../shared/ui/useTableCapacity";
import { WorkflowTable } from "../../shared/ui/WorkflowPaging";

export function QualityPreview({
  preview,
  selectedColumn,
  onColumn,
}: {
  preview: DataPreview;
  selectedColumn: string | null;
  onColumn: (name: string) => void;
}) {
  const [offset, setOffset] = useState(0),
    [columnPage, setColumnPage] = useState(0);
  const { ref, capacity } = useTableCapacity("quality-preview", 27, 30);
  const selectedIndex = selectedColumn
    ? preview.column_names.indexOf(selectedColumn)
    : -1;
  const columnStart =
    selectedIndex >= 0
      ? Math.floor(selectedIndex / 4) * 4
      : Math.min(
          columnPage,
          Math.max(0, Math.ceil(preview.column_names.length / 4) - 1),
        ) * 4;
  const start =
    Math.min(
      Math.floor(offset / capacity),
      Math.max(0, Math.ceil(preview.rows.length / capacity) - 1),
    ) * capacity;
  return (
    <div className="quality-preview-table">
      {preview.column_names.length > 4 && (
        <Pager
          label="Preview columns"
          offset={columnStart}
          size={4}
          total={preview.column_names.length}
          onPage={(value) => {
            setColumnPage(value / 4);
            onColumn(preview.column_names[value]);
          }}
        />
      )}
      <div className="bounded-table" ref={ref}>
        <table aria-label="Source preview">
          <thead>
            <tr>
              <th>#</th>
              {preview.column_names
                .slice(columnStart, columnStart + 4)
                .map((name) => (
                  <th key={name} data-selected={name === selectedColumn}>
                    <button onClick={() => onColumn(name)}>{name}</button>
                  </th>
                ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.slice(start, start + capacity).map((row, index) => (
              <tr key={start + index}>
                <td>{preview.offset + start + index + 1}</td>
                {row.slice(columnStart, columnStart + 4).map((value, i) => (
                  <td
                    key={i}
                    data-selected={
                      preview.column_names[columnStart + i] === selectedColumn
                    }
                    title={value}
                  >
                    {value === "null" ? (
                      <span className="null-cell">null</span>
                    ) : (
                      value
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!preview.rows.length && (
          <p className="bounded-empty">No rows in this preview.</p>
        )}
      </div>
      <Pager
        label="Preview rows"
        offset={start}
        size={capacity}
        total={preview.rows.length}
        onPage={setOffset}
      />
    </div>
  );
}

export function QualityEvidence({
  result,
  headers,
}: {
  result: RuleResult | undefined;
  headers: string[];
}) {
  const [columnPage, setColumnPage] = useState(() =>
    Math.max(0, Math.floor(headers.indexOf(result?.column ?? "") / 4)),
  );
  const selectedIndex = result ? headers.indexOf(result.column) : -1;
  const start =
    Math.min(columnPage, Math.max(0, Math.ceil(headers.length / 4) - 1)) * 4;
  if (!result)
    return (
      <div className="quality-empty-detail">
        <p>This check has no matching result in the last report.</p>
        <small>
          Save and validate to evaluate the current settings. The complete
          previous report remains available above.
        </small>
      </div>
    );
  return (
    <div className="quality-evidence">
      <div className="quality-evidence-summary">
        <strong data-outcome={result.passed ? "passed" : "failed"}>
          {result.passed ? "Passed" : "Failed"} ·{" "}
          {result.violation_count.toLocaleString()} violations
        </strong>
        <span>{result.details}</span>
      </div>
      {result.examples?.length ? (
        <>
          {headers.length > 4 && (
            <Pager
              label="Evidence columns"
              offset={start}
              size={4}
              total={headers.length}
              onPage={(value) => setColumnPage(value / 4)}
            />
          )}
          <WorkflowTable
            label="Violation examples"
            headings={["Original row", ...headers.slice(start, start + 4)]}
            rows={result.examples.map((row) => [
              row.row_index + 1,
              ...row.values.slice(start, start + 4),
            ])}
          />
          <small>
            Bounded examples, not the full set of violations. A row may fail
            more than one check.
            {selectedIndex >= start + 4
              ? " More columns are available above."
              : ""}
          </small>
        </>
      ) : (
        <p>
          {result.passed
            ? "No violating examples for this check."
            : "No row examples were retained for this check. Dataset-level checks do not identify individual rows."}
        </p>
      )}
    </div>
  );
}
