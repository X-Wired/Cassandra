import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { X } from "lucide-react";
import { native } from "../../shared/native/commands";
import { errorMessage } from "../../shared/native/decode";
import type {
  DataPreview,
  DatasetProfile,
  DatasetSelection,
  SelectionDestination,
} from "../../shared/native/types";
import { Pager } from "../../shared/ui/Pager";
import { useTableCapacity } from "../../shared/ui/useTableCapacity";
import { columnLetter, useGridSelection } from "./useGridSelection";
import { EdaSelectionMenu } from "./EdaSelectionMenu";

export function EdaDataTable({
  profile,
  busy,
  expanded = false,
  onAdd,
  onError,
  initialSelection = null,
  onSelectionChange,
}: {
  profile: DatasetProfile;
  busy: boolean;
  expanded?: boolean;
  onAdd: (
    destination: SelectionDestination,
    selection: DatasetSelection,
  ) => Promise<void>;
  onError: (error: unknown) => void;
  initialSelection?: DatasetSelection | null;
  onSelectionChange?: (selection: DatasetSelection | null) => void;
}) {
  const columns = profile.exact_columns.map((column) => column.name);
  const [offset, setOffset] = useState(0);
  const [columnOffset, setColumnOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    origin: HTMLElement | null;
  } | null>(null);
  const [page, setPage] = useState<
    | { status: "loading" }
    | { status: "ready"; preview: DataPreview; key: string }
    | { status: "error"; message: string; key: string }
  >({ status: "loading" });
  const { ref, capacity } = useTableCapacity("preview-grid", 27, 34);
  const columnsPerPage = expanded ? 8 : 4;
  const visibleColumns = columns.slice(
    columnOffset,
    columnOffset + columnsPerPage,
  );
  const columnKey = JSON.stringify(visibleColumns);
  const key = `${profile.dataset_id}:${offset}:${capacity}:${columnKey}:${retry}`;
  const cached = useMemo((): DataPreview | null => {
    const names: string[] = JSON.parse(columnKey);
    const initial = profile.preview;
    const start = offset - initial.offset;
    const count = Math.min(capacity, profile.row_count - offset);
    const indices = names.map((name) => initial.column_names.indexOf(name));
    if (
      !names.length ||
      start < 0 ||
      start + count > initial.rows.length ||
      indices.some((index) => index < 0)
    )
      return null;
    return {
      ...initial,
      offset,
      column_names: names,
      row_count: count,
      rows: initial.rows
        .slice(start, start + count)
        .map((row) => indices.map((index) => row[index])),
    };
  }, [profile.preview, profile.row_count, offset, capacity, columnKey]);
  useEffect(() => {
    if (cached) return;
    let active = true;
    const names: string[] = JSON.parse(columnKey);
    if (!names.length) return;
    void native
      .selectionPreview(profile.dataset_id, offset, capacity, names)
      .then(
        (preview) => {
          if (active) setPage({ status: "ready", preview, key });
        },
        (error: unknown) => {
          if (active)
            setPage({ status: "error", message: errorMessage(error), key });
        },
      );
    return () => {
      active = false;
    };
  }, [profile.dataset_id, offset, capacity, columnKey, key, cached]);
  const preview =
    cached ??
    (page.status === "ready" && page.key === key ? page.preview : null);
  const failure =
    page.status === "error" && page.key === key ? page.message : null;
  const grid = useGridSelection({
    rows: profile.row_count,
    columns: columns.length,
    offset,
    columnOffset,
    capacity,
    columnsPerPage,
    onRows: setOffset,
    onColumns: setColumnOffset,
    ready: preview !== null,
    busy,
    tableRef: ref,
    initialSelection:
      initialSelection?.dataset_id === profile.dataset_id &&
      initialSelection.columns.length
        ? {
            mode: "cells",
            anchor: {
              row: initialSelection.row_range?.start ?? 0,
              column: Math.max(0, columns.indexOf(initialSelection.columns[0])),
            },
            focus: {
              row: (initialSelection.row_range?.end ?? profile.row_count) - 1,
              column: Math.max(
                0,
                columns.indexOf(
                  initialSelection.columns[initialSelection.columns.length - 1],
                ),
              ),
            },
          }
        : null,
  });
  const { bounds, selection } = grid;
  const hasVisibleFocus =
    selection !== null &&
    selection.focus.row >= offset &&
    selection.focus.row < offset + (preview?.rows.length ?? 0) &&
    selection.focus.column >= columnOffset &&
    selection.focus.column < columnOffset + visibleColumns.length;
  const range = bounds
    ? `${columnLetter(bounds.columnStart)}${bounds.rowStart + 1}:${columnLetter(bounds.columnEnd)}${bounds.rowEnd + 1}`
    : "No selection";
  const rowCount = bounds ? bounds.rowEnd - bounds.rowStart + 1 : 0;
  const columnCount = bounds ? bounds.columnEnd - bounds.columnStart + 1 : 0;
  const allColumnKey = JSON.stringify(columns);
  const boundsKey = JSON.stringify(bounds);
  const selectedData = useMemo<DatasetSelection | null>(() => {
    const bounds: {
      rowStart: number;
      rowEnd: number;
      columnStart: number;
      columnEnd: number;
    } | null = JSON.parse(boundsKey);
    return bounds
      ? {
          dataset_id: profile.dataset_id,
          rows: null,
          ...(bounds.rowStart === 0 && bounds.rowEnd === profile.row_count - 1
            ? {}
            : {
                row_range: { start: bounds.rowStart, end: bounds.rowEnd + 1 },
              }),
          columns: (JSON.parse(allColumnKey) as string[]).slice(
            bounds.columnStart,
            bounds.columnEnd + 1,
          ),
        }
      : null;
  }, [profile.dataset_id, profile.row_count, boundsKey, allColumnKey]);
  useEffect(() => {
    onSelectionChange?.(selectedData);
  }, [onSelectionChange, selectedData]);
  const add = (destination: SelectionDestination) => {
    if (!bounds || busy) return;
    void onAdd(destination, {
      dataset_id: profile.dataset_id,
      rows: null,
      ...(rowCount === profile.row_count
        ? {}
        : { row_range: { start: bounds.rowStart, end: bounds.rowEnd + 1 } }),
      columns: columns.slice(bounds.columnStart, bounds.columnEnd + 1),
    }).catch(onError);
  };
  const closeMenu = (restoreFocus: boolean) => {
    setMenu(null);
    if (restoreFocus && menu?.origin?.isConnected)
      menu.origin.focus({ preventScroll: true });
  };
  const openMenu = (
    event: MouseEvent<HTMLElement>,
    cell?: { row: number; column: number },
  ) => {
    event.preventDefault();
    event.stopPropagation();
    grid.context(cell);
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[role="gridcell"], button')
        : null;
    const origin =
      target ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    setMenu({ x: event.clientX, y: event.clientY, origin });
  };
  const openMenuWithKeyboard = (
    event: KeyboardEvent<HTMLElement>,
    cell?: { row: number; column: number },
  ) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
      return false;
    event.preventDefault();
    event.stopPropagation();
    grid.context(cell);
    const origin =
      event.target instanceof HTMLElement ? event.target : event.currentTarget;
    const rect = origin.getBoundingClientRect();
    setMenu({ x: rect.left, y: rect.bottom, origin });
    return true;
  };
  return (
    <div className="eda-preview-grid">
      <div className="eda-grid-toolbar">
        <span className="eda-grid-address" aria-label="Selected range">
          {range}
        </span>
        <span className="eda-grid-hint">Drag to select · Shift to extend</span>
        <button
          className="eda-grid-clear"
          aria-label="Clear selection"
          title="Clear selection"
          disabled={busy || !bounds}
          onClick={grid.clear}
        >
          <X size={12} />
        </button>
      </div>
      <div
        className="bounded-table eda-grid"
        ref={ref}
        aria-busy={!preview && !failure}
        onContextMenu={(event) => openMenu(event)}
      >
        <table
          role="grid"
          aria-label="Data preview cells"
          aria-rowcount={profile.row_count + 1}
          aria-colcount={columns.length + 1}
          aria-multiselectable="true"
          onKeyDown={(event) => {
            if (openMenuWithKeyboard(event)) return;
            if (
              (event.ctrlKey || event.metaKey) &&
              event.key.toLowerCase() === "a"
            ) {
              event.preventDefault();
              grid.selectAll();
            }
          }}
        >
          <thead>
            <tr role="row">
              <th role="columnheader" className="eda-grid-row-number">
                <button
                  aria-label="Select all cells"
                  title="Select all cells (Ctrl+A)"
                  disabled={busy || !profile.row_count || !columns.length}
                  onClick={grid.selectAll}
                >
                  ▦
                </button>
              </th>
              {visibleColumns.map((name, index) => {
                const column = columnOffset + index;
                return (
                  <th
                    role="columnheader"
                    aria-colindex={column + 2}
                    key={name}
                    className={
                      bounds &&
                      column >= bounds.columnStart &&
                      column <= bounds.columnEnd
                        ? "eda-grid-header-selected"
                        : ""
                    }
                  >
                    <button
                      aria-label={`Select column ${name}`}
                      title={`${columnLetter(column)} · ${name}`}
                      disabled={busy}
                      onPointerDown={(event) =>
                        grid.start("columns", { row: 0, column }, event)
                      }
                      onPointerEnter={() =>
                        grid.extend({ row: 0, column }, "columns")
                      }
                      onClick={(event) => {
                        if (event.detail === 0)
                          grid.header("columns", { row: 0, column });
                      }}
                    >
                      <span>{columnLetter(column)}</span>
                      <strong>{name}</strong>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {preview?.rows.slice(0, capacity).map((row, rowIndex) => {
              const rowNumber = offset + rowIndex;
              return (
                <tr role="row" aria-rowindex={rowNumber + 2} key={rowNumber}>
                  <th
                    role="rowheader"
                    className={`eda-grid-row-number${bounds && rowNumber >= bounds.rowStart && rowNumber <= bounds.rowEnd ? " eda-grid-header-selected" : ""}`}
                  >
                    <button
                      aria-label={`Select row ${rowNumber + 1}`}
                      disabled={busy}
                      onPointerDown={(event) =>
                        grid.start("rows", { row: rowNumber, column: 0 }, event)
                      }
                      onPointerEnter={() =>
                        grid.extend({ row: rowNumber, column: 0 }, "rows")
                      }
                      onClick={(event) => {
                        if (event.detail === 0)
                          grid.header("rows", { row: rowNumber, column: 0 });
                      }}
                    >
                      {rowNumber + 1}
                    </button>
                  </th>
                  {row.map((value, index) => {
                    const column = columnOffset + index;
                    const selected =
                      bounds !== null &&
                      rowNumber >= bounds.rowStart &&
                      rowNumber <= bounds.rowEnd &&
                      column >= bounds.columnStart &&
                      column <= bounds.columnEnd;
                    const active =
                      selection?.focus.row === rowNumber &&
                      selection.focus.column === column;
                    const border =
                      selected && bounds
                        ? [
                            rowNumber === bounds.rowStart ? "range-top" : "",
                            rowNumber === bounds.rowEnd ? "range-bottom" : "",
                            column === bounds.columnStart ? "range-left" : "",
                            column === bounds.columnEnd ? "range-right" : "",
                          ].join(" ")
                        : "";
                    return (
                      <td
                        role="gridcell"
                        aria-label={`${columnLetter(column)}${rowNumber + 1}: ${value}`}
                        aria-colindex={column + 2}
                        aria-selected={selected}
                        tabIndex={
                          active ||
                          (!hasVisibleFocus && rowIndex === 0 && index === 0)
                            ? 0
                            : -1
                        }
                        data-cell={`${rowNumber}:${column}`}
                        key={column}
                        title={value}
                        aria-haspopup="menu"
                        className={`${border}${active ? " eda-grid-active" : ""}`}
                        onPointerDown={(event) =>
                          grid.start("cells", { row: rowNumber, column }, event)
                        }
                        onPointerEnter={() =>
                          grid.extend({ row: rowNumber, column }, "cells")
                        }
                        onKeyDown={(event) => {
                          if (
                            !openMenuWithKeyboard(event, {
                              row: rowNumber,
                              column,
                            })
                          )
                            grid.keyDown({ row: rowNumber, column }, event);
                        }}
                        onContextMenu={(event) =>
                          openMenu(event, { row: rowNumber, column })
                        }
                      >
                        {value === "null" ? (
                          <span className="null-cell">null</span>
                        ) : (
                          value
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!preview && (
          <div className="bounded-empty" role={failure ? "alert" : "status"}>
            {failure ??
              (columns.length ? "Loading rows…" : "No columns available.")}
            {failure && (
              <button
                className="button secondary small"
                onClick={() => setRetry((value) => value + 1)}
              >
                Retry rows
              </button>
            )}
          </div>
        )}
        {preview && !preview.rows.length && (
          <div className="bounded-empty">No rows in this dataset.</div>
        )}
      </div>
      <div className="eda-grid-pagers">
        <Pager
          label="Rows"
          offset={offset}
          size={capacity}
          total={profile.row_count}
          onPage={setOffset}
          disabled={busy || (!preview && !failure)}
        />
        <Pager
          label="Columns"
          offset={columnOffset}
          size={columnsPerPage}
          total={columns.length}
          onPage={setColumnOffset}
          disabled={busy}
        />
        <label title="Jump to a row">
          Row
          <input
            aria-label="Go to row"
            type="number"
            min={1}
            max={profile.row_count}
            value={offset + 1}
            disabled={busy || !profile.row_count}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (
                Number.isSafeInteger(value) &&
                value >= 1 &&
                value <= profile.row_count
              )
                setOffset(value - 1);
            }}
          />
        </label>
      </div>
      <div className="eda-grid-footer">
        <span
          role="status"
          title={`${range} · ${rowCount.toLocaleString()} rows × ${columnCount.toLocaleString()} columns`}
        >
          {busy
            ? "Saving selection…"
            : bounds
              ? `${rowCount.toLocaleString()} rows × ${columnCount.toLocaleString()} columns`
              : "Select cells to reuse"}
        </span>
        <span>Right-click for actions</span>
      </div>
      {menu && (
        <EdaSelectionMenu
          x={menu.x}
          y={menu.y}
          canAdd={bounds !== null && !busy}
          onClose={closeMenu}
          onAdd={(destination) => {
            closeMenu(true);
            add(destination);
          }}
        />
      )}
    </div>
  );
}
