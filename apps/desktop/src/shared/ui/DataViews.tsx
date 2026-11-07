import type { DataPreview, CorrelationProfile } from "../native/types";
import { BarChart3, FolderOpen } from "lucide-react";
export function DataTable({ preview }: { preview: DataPreview }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th className="row-number">#</th>
            {preview.column_names.map((name) => (
              <th key={name}>{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {preview.rows.map((row, index) => (
            <tr key={`${preview.offset}-${index}`}>
              <td className="row-number">{preview.offset + index + 1}</td>
              {row.map((cell, cellIndex) => (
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
      {!preview.rows.length && (
        <div className="table-empty">No rows in this preview.</div>
      )}
    </div>
  );
}
export function CorrelationHeatmap({
  columns,
  values,
  defined,
  pair_counts,
}: CorrelationProfile) {
  const color = (value: number) => {
    const amount = (value + 1) / 2;
    const channels = [
      Math.round(248 * (1 - amount) + 56 * amount),
      Math.round(113 * (1 - amount) + 189 * amount),
      Math.round(113 * (1 - amount) + 248 * amount),
    ];
    return `rgb(${channels.join(",")})`;
  };
  return (
    <>
      <div className="panel-heading">
        <div>
          <h2>Relationships</h2>
          <p>Pearson correlation across numeric columns</p>
        </div>
        <span className="preview-tag">{columns.length} FEATURES</span>
      </div>
      <div className="heatmap-wrap">
        <table className="heatmap">
          <thead>
            <tr>
              <th />{" "}
              {columns.map((column) => (
                <th key={column} title={column}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {values.map((row, rowIndex) => (
              <tr key={columns[rowIndex]}>
                <th title={columns[rowIndex]}>{columns[rowIndex]}</th>
                {row.map((value, columnIndex) => (
                  <td
                    key={columns[columnIndex]}
                    title={`${columns[rowIndex]} × ${columns[columnIndex]} · ${pair_counts[rowIndex]?.[columnIndex] ?? 0} valid pairs`}
                    style={{
                      backgroundColor: defined[rowIndex]?.[columnIndex]
                        ? color(value)
                        : "#303540",
                    }}
                  >
                    {defined[rowIndex]?.[columnIndex]
                      ? value.toFixed(2)
                      : "N/A"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
export function EmptyState({
  icon: Icon,
  title,
  text,
  action,
  onClick,
}: {
  icon: typeof BarChart3;
  title: string;
  text: string;
  action: string;
  onClick: () => void;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon size={23} />
      </div>
      <h2>{title}</h2>
      <p>{text}</p>
      <button className="button primary" onClick={onClick}>
        <FolderOpen size={15} />
        {action}
      </button>
    </div>
  );
}
export function EmptyHint({
  icon: Icon,
  text,
}: {
  icon: typeof BarChart3;
  text: string;
}) {
  return (
    <div className="empty-hint">
      <Icon size={17} />
      {text}
    </div>
  );
}
