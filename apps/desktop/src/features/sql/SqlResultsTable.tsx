import { useEffect, useMemo, useRef, useState } from "react";
import { native } from "../../shared/native/commands";
import { errorMessage } from "../../shared/native/decode";
import type { DataPreview } from "../../shared/native/types";

const ROW_HEIGHT = 28;
const COLUMN_WIDTH = 160;
const MAX_SCROLL_HEIGHT = 8_000_000;

function windowPreview(
  source: DataPreview | null,
  start: number,
  count: number,
  columns: string[],
): DataPreview | null {
  if (
    !source ||
    start < source.offset ||
    start >= source.offset + source.rows.length
  )
    return null;
  const indices = columns.map((name) => source.column_names.indexOf(name));
  if (indices.some((index) => index < 0)) return null;
  const rows = source.rows
    .slice(start - source.offset, start - source.offset + count)
    .map((row) => indices.map((index) => row[index]));
  return {
    ...source,
    offset: start,
    column_names: columns,
    row_count: rows.length,
    rows,
  };
}

export function SqlResultsTable({
  preview,
  columns = preview.column_names,
}: {
  preview: DataPreview;
  columns?: string[];
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({
    top: 0,
    left: 0,
    width: 960,
    height: 360,
  });
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState<
    | { status: "idle" }
    | { status: "ready"; data: DataPreview }
    | { status: "error"; key: string; message: string }
  >({ status: "idle" });
  useEffect(() => {
    if (!viewport.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) =>
      setScroll((current) => ({
        ...current,
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      })),
    );
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);
  const bodyHeight = Math.min(
    preview.total_rows * ROW_HEIGHT,
    MAX_SCROLL_HEIGHT,
  );
  const viewportRows = Math.max(
    1,
    Math.ceil((scroll.height - 32) / ROW_HEIGHT),
  );
  const maxFirstRow = Math.max(0, preview.total_rows - viewportRows);
  const firstRow = Math.max(
    0,
    Math.min(
      maxFirstRow,
      Math.floor(
        (scroll.top / Math.max(1, bodyHeight - (scroll.height - 32))) *
          maxFirstRow,
      ),
    ),
  );
  const start = Math.max(0, firstRow - 8);
  const count = Math.max(
    0,
    Math.min(
      200,
      Math.ceil((scroll.height - 32) / ROW_HEIGHT) + 16,
      preview.total_rows - start,
    ),
  );
  const firstColumn = Math.max(
    0,
    Math.floor(Math.max(0, scroll.left - 48) / COLUMN_WIDTH) - 2,
  );
  const visibleColumns = columns.slice(
    firstColumn,
    firstColumn + Math.min(32, Math.ceil(scroll.width / COLUMN_WIDTH) + 4),
  );
  const columnKey = JSON.stringify(visibleColumns);
  const block = Math.floor(start / 128) * 128;
  const requestKey = `${preview.dataset_id}:${block}:${columnKey}:${retry}`;
  const visible = useMemo(() => {
    const names: string[] = JSON.parse(columnKey);
    const loaded =
      page.status === "ready"
        ? windowPreview(page.data, start, count, names)
        : null;
    return loaded ?? windowPreview(preview, start, count, names);
  }, [page, preview, start, count, columnKey]);
  const ready = preview.total_rows === 0 || visible?.rows.length === count;
  useEffect(() => {
    if (ready || !visibleColumns.length) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const names: string[] = JSON.parse(columnKey);
      void native.selectionPreview(preview.dataset_id, block, 512, names).then(
        (data) => {
          if (active) setPage({ status: "ready", data });
        },
        (error: unknown) => {
          if (active)
            setPage({
              status: "error",
              key: requestKey,
              message: errorMessage(error),
            });
        },
      );
    }, 40);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    ready,
    preview.dataset_id,
    block,
    columnKey,
    requestKey,
    visibleColumns.length,
  ]);
  const loadedRows = visible?.rows.length ?? 0;
  const topSpace = Math.min(
    Math.max(0, scroll.top - (firstRow - start) * ROW_HEIGHT),
    Math.max(0, bodyHeight - count * ROW_HEIGHT),
  );
  const bottomSpace = Math.max(0, bodyHeight - topSpace - count * ROW_HEIGHT);
  const beforeColumns = firstColumn * COLUMN_WIDTH;
  const afterColumns =
    Math.max(0, columns.length - firstColumn - visibleColumns.length) *
    COLUMN_WIDTH;
  const colSpan = visibleColumns.length + 3;
  const failure =
    !ready && page.status === "error" && page.key === requestKey
      ? page.message
      : null;
  return (
    <div className="sql-results-table">
      <div
        ref={viewport}
        className="sql-results-scroll"
        role="region"
        aria-label="Scrollable query results"
        tabIndex={0}
        onScroll={(event) => {
          const target = event.currentTarget;
          setScroll((current) => ({
            ...current,
            top: target.scrollTop,
            left: target.scrollLeft,
          }));
        }}
      >
        <table
          aria-label="SQL result data"
          aria-rowcount={preview.total_rows + 1}
          aria-colcount={columns.length + 1}
          style={{ width: 48 + columns.length * COLUMN_WIDTH }}
        >
          <colgroup>
            <col style={{ width: 48 }} />
            <col style={{ width: beforeColumns }} />
            {visibleColumns.map((name) => (
              <col key={name} style={{ width: COLUMN_WIDTH }} />
            ))}
            <col style={{ width: afterColumns }} />
          </colgroup>
          <thead>
            <tr>
              <th className="sql-result-row-number">#</th>
              <th aria-hidden="true" />
              {visibleColumns.map((name, index) => (
                <th
                  key={name}
                  title={name}
                  aria-colindex={firstColumn + index + 2}
                >
                  {name}
                </th>
              ))}
              <th aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            {topSpace > 0 && (
              <tr aria-hidden="true" className="sql-result-spacer">
                <td colSpan={colSpan} style={{ height: topSpace }} />
              </tr>
            )}
            {Array.from({ length: count }, (_, index) => (
              <tr key={start + index} aria-rowindex={start + index + 2}>
                <th className="sql-result-row-number" scope="row">
                  {(start + index + 1).toLocaleString()}
                </th>
                <td aria-hidden="true" />
                {visibleColumns.map((name, column) => (
                  <td
                    key={name}
                    aria-colindex={firstColumn + column + 2}
                    title={visible?.rows[index]?.[column]}
                  >
                    {index < loadedRows ? (
                      visible!.rows[index][column] === "null" ? (
                        <span className="null-cell">null</span>
                      ) : (
                        visible!.rows[index][column]
                      )
                    ) : (
                      "…"
                    )}
                  </td>
                ))}
                <td aria-hidden="true" />
              </tr>
            ))}
            {bottomSpace > 0 && (
              <tr aria-hidden="true" className="sql-result-spacer">
                <td colSpan={colSpan} style={{ height: bottomSpace }} />
              </tr>
            )}
          </tbody>
        </table>
        {!preview.total_rows && (
          <div className="sql-empty">No rows returned.</div>
        )}
      </div>
      {failure && (
        <div className="sql-results-error" role="alert">
          {failure}
          <button
            className="button secondary small"
            onClick={() => setRetry((current) => current + 1)}
          >
            Retry rows
          </button>
        </div>
      )}
      <div className="sql-results-scroll-status" role="status">
        {preview.total_rows.toLocaleString()} rows ·{" "}
        {preview.total_columns.toLocaleString()} columns ·{" "}
        {ready ? "Scroll to explore" : "Loading visible rows…"}
      </div>
    </div>
  );
}
