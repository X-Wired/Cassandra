import { useState, type ReactNode } from "react";
import { Pager } from "./Pager";
import { useTableCapacity } from "./useTableCapacity";

export function PageItems<T>({
  items,
  label,
  size = 1,
  render,
}: {
  items: readonly T[];
  label: string;
  size?: number;
  render: (item: T, index: number) => ReactNode;
}) {
  const [offset, setOffset] = useState(0);
  const start = Math.min(
    offset,
    Math.max(0, Math.ceil(items.length / size) - 1) * size,
  );
  return (
    <>
      {items.length > size && (
        <Pager
          label={label}
          offset={start}
          size={size}
          total={items.length}
          onPage={setOffset}
        />
      )}
      {items
        .slice(start, start + size)
        .map((item, i) => render(item, start + i))}
    </>
  );
}

export function WorkflowTable({
  headings,
  rows,
  label,
}: {
  headings: string[];
  rows: ReactNode[][];
  label: string;
}) {
  const { ref, capacity } = useTableCapacity();
  const [offset, setOffset] = useState(0);
  const start =
    Math.min(
      Math.floor(offset / capacity),
      Math.max(0, Math.ceil(rows.length / capacity) - 1),
    ) * capacity;
  return (
    <div className="paged-data">
      <div className="bounded-table" ref={ref}>
        <table aria-label={label}>
          <thead>
            <tr>
              {headings.map((name, i) => (
                <th key={i} title={name}>
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, start + capacity).map((row, i) => (
              <tr key={start + i}>
                {row.map((cell, j) => (
                  <td
                    key={j}
                    title={typeof cell === "string" ? cell : undefined}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <div className="bounded-empty">No {label.toLowerCase()}.</div>
        )}
      </div>
      <Pager
        label={label}
        offset={start}
        size={capacity}
        total={rows.length}
        onPage={setOffset}
      />
    </div>
  );
}
