import { useState } from "react";
import type { DataPreview } from "../native/types";
import { Pager } from "./Pager";
import { useTableCapacity } from "./useTableCapacity";
import "./bounded.css";

export function PagedDataTable({
  preview,
  onPage,
  columnsPerPage = 4,
  loading,
}: {
  preview: DataPreview;
  onPage: (offset: number) => void;
  columnsPerPage?: number;
  loading?: boolean;
}) {
  const [rowOffset, setRowOffset] = useState(preview.offset);
  const [columnOffset, setColumnOffset] = useState(0);
  const { ref, capacity } = useTableCapacity();
  const localOffset = rowOffset - preview.offset;
  const isLoaded = localOffset >= 0 && localOffset < preview.rows.length;
  const rows = isLoaded
    ? preview.rows.slice(localOffset, localOffset + capacity)
    : [];
  const pageSize = isLoaded
    ? Math.min(capacity, preview.rows.length - localOffset)
    : capacity;
  const goToRows = (offset: number) => {
    setRowOffset(offset);
    if (
      offset < preview.offset ||
      offset >= preview.offset + preview.rows.length
    )
      onPage(offset);
  };
  return (
    <div className="paged-data">
      <div className="paged-data-controls">
        <label>
          <span>Preview columns</span>
          <select
            aria-label="Preview columns"
            value={String(columnOffset)}
            onChange={(event) => setColumnOffset(Number(event.target.value))}
          >
            {Array.from(
              {
                length: Math.ceil(preview.column_names.length / columnsPerPage),
              },
              (_, index) => (
                <option key={index} value={index * columnsPerPage}>
                  Columns {index * columnsPerPage + 1}–
                  {Math.min(
                    (index + 1) * columnsPerPage,
                    preview.column_names.length,
                  )}
                </option>
              ),
            )}
          </select>
        </label>
        <span>
          {preview.total_columns.toLocaleString()} columns
          {preview.total_columns > preview.column_names.length
            ? ` · first ${preview.column_names.length} available`
            : ""}
        </span>
      </div>
      <div className="bounded-table" ref={ref} aria-busy={loading}>
        <table>
          <thead>
            <tr>
              <th className="bounded-row-number">#</th>
              {preview.column_names
                .slice(columnOffset, columnOffset + columnsPerPage)
                .map((name) => (
                  <th key={name} title={name}>
                    {name}
                  </th>
                ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={rowOffset + index}>
                <td className="bounded-row-number">{rowOffset + index + 1}</td>
                {row
                  .slice(columnOffset, columnOffset + columnsPerPage)
                  .map((cell, cellIndex) => (
                    <td key={cellIndex} title={cell}>
                      {cell === "null" ? (
                        <span className="null-cell">null</span>
                      ) : (
                        cell
                      )}
                    </td>
                  ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <div className="bounded-empty" role="status">
            {!preview.total_rows ? (
              "No rows in this preview."
            ) : loading !== false ? (
              "Loading rows…"
            ) : (
              <>
                <span>Rows could not be loaded.</span>
                <button
                  className="button secondary small"
                  onClick={() => onPage(rowOffset)}
                >
                  Retry rows
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <Pager
        label="Rows"
        offset={rowOffset}
        size={pageSize}
        total={preview.total_rows}
        onPage={goToRows}
        disabled={loading === true}
      />
    </div>
  );
}
