import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";

type Cell = { row: number; column: number };
type Mode = "cells" | "rows" | "columns" | "all";
type Selection = { mode: Mode; anchor: Cell; focus: Cell };
type Edge = { row: number; column: number };

export function columnLetter(index: number): string {
  let label = "";
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26))
    label = String.fromCharCode(65 + ((value - 1) % 26)) + label;
  return label;
}

export function useGridSelection({
  rows,
  columns,
  offset,
  columnOffset,
  capacity,
  columnsPerPage,
  onRows,
  onColumns,
  ready,
  busy,
  tableRef,
  initialSelection = null,
}: {
  rows: number;
  columns: number;
  offset: number;
  columnOffset: number;
  capacity: number;
  columnsPerPage: number;
  onRows: (offset: number) => void;
  onColumns: (offset: number) => void;
  ready: boolean;
  busy: boolean;
  tableRef: RefObject<HTMLDivElement>;
  initialSelection?: Selection | null;
}) {
  const [selection, setSelection] = useState<Selection | null>(
    initialSelection,
  );
  const [edge, setEdge] = useState<Edge | null>(null);
  const dragging = useRef(false);
  const keyboardTarget = useRef<Cell | null>(null);
  const mode = selection?.mode;
  useEffect(() => {
    const stop = () => {
      dragging.current = false;
      setEdge(null);
    };
    const move = (event: globalThis.PointerEvent) => {
      if (!dragging.current || busy || !tableRef.current) return;
      const rect = tableRef.current.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const row =
        mode === "columns"
          ? 0
          : event.clientY < rect.top + 34
            ? -1
            : event.clientY > rect.bottom - 18
              ? 1
              : 0;
      const column =
        mode === "rows"
          ? 0
          : event.clientX < rect.left + 42
            ? -1
            : event.clientX > rect.right - 18
              ? 1
              : 0;
      setEdge((current) =>
        current?.row === row && current.column === column
          ? current
          : { row, column },
      );
    };
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    window.addEventListener("pointermove", move);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      window.removeEventListener("pointermove", move);
    };
  }, [busy, mode, tableRef]);
  useEffect(() => {
    if (!edge || (!edge.row && !edge.column) || !ready || busy) return;
    const timer = window.setInterval(() => {
      if (!dragging.current) return;
      const row =
        edge.row > 0
          ? offset + capacity < rows
            ? offset + capacity
            : offset
          : Math.max(0, offset + edge.row * capacity);
      const column =
        edge.column > 0
          ? columnOffset + columnsPerPage < columns
            ? columnOffset + columnsPerPage
            : columnOffset
          : Math.max(0, columnOffset + edge.column * columnsPerPage);
      if (row === offset && column === columnOffset) return;
      onRows(row);
      onColumns(column);
      setSelection((current) =>
        current
          ? {
              ...current,
              focus: {
                row: edge.row
                  ? Math.min(rows - 1, row + (edge.row > 0 ? capacity - 1 : 0))
                  : current.focus.row,
                column: edge.column
                  ? Math.min(
                      columns - 1,
                      column + (edge.column > 0 ? columnsPerPage - 1 : 0),
                    )
                  : current.focus.column,
              },
            }
          : current,
      );
    }, 350);
    return () => window.clearInterval(timer);
  }, [
    edge,
    ready,
    busy,
    rows,
    columns,
    offset,
    columnOffset,
    capacity,
    columnsPerPage,
    onRows,
    onColumns,
  ]);

  useEffect(() => {
    if (!ready || !keyboardTarget.current) return;
    const { row, column } = keyboardTarget.current;
    const cell = tableRef.current?.querySelector<HTMLElement>(
      `[data-cell="${row}:${column}"]`,
    );
    if (cell) {
      cell.focus({ preventScroll: true });
      keyboardTarget.current = null;
    }
  }, [ready, selection, offset, columnOffset, tableRef]);

  const selectAll = () => {
    if (!busy && rows && columns)
      setSelection({
        mode: "all",
        anchor: { row: 0, column: 0 },
        focus: { row: rows - 1, column: columns - 1 },
      });
  };
  const start = (
    nextMode: Mode,
    cell: Cell,
    event: PointerEvent<HTMLElement>,
  ) => {
    if (event.button > 0 || busy || !rows || !columns) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    dragging.current = nextMode !== "all";
    setSelection((current) => ({
      mode: nextMode,
      anchor:
        event.shiftKey && current?.mode === nextMode ? current.anchor : cell,
      focus: cell,
    }));
  };
  const extend = (cell: Cell, nextMode: Mode) => {
    if (dragging.current && !busy)
      setSelection((current) =>
        current?.mode === nextMode ? { ...current, focus: cell } : current,
      );
  };
  const header = (nextMode: "rows" | "columns", cell: Cell) => {
    if (!busy && rows && columns)
      setSelection({ mode: nextMode, anchor: cell, focus: cell });
  };
  const keyDown = (cell: Cell, event: KeyboardEvent<HTMLElement>) => {
    if (busy || !rows || !columns || event.altKey) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selectAll();
      return;
    }
    const isFocusVisible =
      selection !== null &&
      selection.focus.row >= offset &&
      selection.focus.row < offset + capacity &&
      selection.focus.column >= columnOffset &&
      selection.focus.column < columnOffset + columnsPerPage;
    const next = {
      ...(selection?.mode === "cells" && isFocusVisible
        ? selection.focus
        : cell),
    };
    if (event.key === "ArrowDown") next.row++;
    else if (event.key === "ArrowUp") next.row--;
    else if (event.key === "ArrowRight") next.column++;
    else if (event.key === "ArrowLeft") next.column--;
    else if (event.key === "Home") {
      next.column = 0;
      if (event.ctrlKey || event.metaKey) next.row = 0;
    } else if (event.key === "End") {
      next.column = columns - 1;
      if (event.ctrlKey || event.metaKey) next.row = rows - 1;
    } else return;
    event.preventDefault();
    next.row = Math.max(0, Math.min(rows - 1, next.row));
    next.column = Math.max(0, Math.min(columns - 1, next.column));
    setSelection((current) => ({
      mode: "cells",
      anchor: event.shiftKey ? (current?.anchor ?? cell) : next,
      focus: next,
    }));
    keyboardTarget.current = next;
    if (next.row < offset || next.row >= offset + capacity)
      onRows(Math.floor(next.row / capacity) * capacity);
    if (
      next.column < columnOffset ||
      next.column >= columnOffset + columnsPerPage
    )
      onColumns(Math.floor(next.column / columnsPerPage) * columnsPerPage);
  };
  const bounds =
    selection && rows && columns
      ? {
          rowStart:
            selection.mode === "columns" || selection.mode === "all"
              ? 0
              : Math.min(selection.anchor.row, selection.focus.row),
          rowEnd:
            selection.mode === "columns" || selection.mode === "all"
              ? rows - 1
              : Math.max(selection.anchor.row, selection.focus.row),
          columnStart:
            selection.mode === "rows" || selection.mode === "all"
              ? 0
              : Math.min(selection.anchor.column, selection.focus.column),
          columnEnd:
            selection.mode === "rows" || selection.mode === "all"
              ? columns - 1
              : Math.max(selection.anchor.column, selection.focus.column),
        }
      : null;
  const context = (cell?: Cell) => {
    dragging.current = false;
    setEdge(null);
    if (!cell || busy || !rows || !columns) return;
    if (
      bounds &&
      cell.row >= bounds.rowStart &&
      cell.row <= bounds.rowEnd &&
      cell.column >= bounds.columnStart &&
      cell.column <= bounds.columnEnd
    )
      return;
    setSelection({ mode: "cells", anchor: cell, focus: cell });
  };
  return {
    selection,
    bounds,
    start,
    extend,
    header,
    keyDown,
    selectAll,
    context,
    clear: () => setSelection(null),
  };
}
