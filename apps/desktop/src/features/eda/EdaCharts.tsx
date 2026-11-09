import type { ColumnProfile, DatasetSummary } from "../../shared/native/types";
import { EdaEmpty, fmt } from "./EdaCard";
export function HistogramCard({ column }: { column: ColumnProfile }) {
  const histogram = column.histogram;
  if (!histogram)
    return (
      <EdaEmpty
        text={`No finite observations for ${column.name}. Statistics are N/A.`}
      />
    );
  const max = Math.max(1, ...histogram.counts);
  const width = 420;
  const height = 100;
  const gap = 2;
  const barWidth = Math.max(
    1,
    (width - gap * histogram.counts.length) / histogram.counts.length,
  );
  const xFor = (value?: number | null) =>
    value == null ||
    column.min == null ||
    column.max == null ||
    column.max === column.min
      ? 0
      : (100 * (value - column.min)) / (column.max - column.min);
  return (
    <div className="histogram-card">
      <div className="histogram-title">
        <b title={column.name}>{column.name}</b>
        <span>n={(column.count ?? 0).toLocaleString()}</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Distribution histogram for ${column.name}`}
      >
        {histogram.counts.map((count, index) => {
          const barHeight = (count / max) * 78;
          const x = index * (barWidth + gap);
          return (
            <rect
              key={index}
              x={x}
              y={height - 12 - barHeight}
              width={barWidth}
              height={barHeight}
              rx="2"
              fill="#8e7ce9"
            >
              <title>{`${fmt(histogram.edges[index])}–${fmt(histogram.edges[index + 1])}: ${count}`}</title>
            </rect>
          );
        })}
        {column.q25 != null && (
          <line
            x1={(xFor(column.q25) * width) / 100}
            x2={(xFor(column.q25) * width) / 100}
            y1="5"
            y2="88"
            stroke="#65c9a7"
            strokeDasharray="3 3"
          />
        )}
        {column.median != null && (
          <line
            x1={(xFor(column.median) * width) / 100}
            x2={(xFor(column.median) * width) / 100}
            y1="5"
            y2="88"
            stroke="#f3c86a"
            strokeWidth="2"
          />
        )}
        {column.q75 != null && (
          <line
            x1={(xFor(column.q75) * width) / 100}
            x2={(xFor(column.q75) * width) / 100}
            y1="5"
            y2="88"
            stroke="#65c9a7"
            strokeDasharray="3 3"
          />
        )}
      </svg>
      <div className="histogram-axis">
        <span>{fmt(column.min)}</span>
        <span>Q1 · median · Q3</span>
        <span>{fmt(column.max)}</span>
      </div>
    </div>
  );
}
export function BoxplotRow({ column }: { column: ColumnProfile }) {
  return (
    <div className="boxplot-row">
      <span title={column.name}>{column.name}</span>
      <div>
        <i />
        <b
          style={{
            left: `${column.min != null && column.max != null && column.max !== column.min && column.q25 != null ? ((column.q25 - column.min) / (column.max - column.min)) * 100 : 0}%`,
            width: `${column.min != null && column.max != null && column.max !== column.min && column.q25 != null && column.q75 != null ? Math.max(2, ((column.q75 - column.q25) / (column.max - column.min)) * 100) : 2}%`,
          }}
        />
        <em
          style={{
            left: `${column.min != null && column.max != null && column.max !== column.min && column.median != null ? ((column.median - column.min) / (column.max - column.min)) * 100 : 1}%`,
          }}
        />
        <i />
      </div>
      <small>
        {fmt(column.min)}—{fmt(column.max)}
      </small>
    </div>
  );
}
export function MissingnessMap({
  profile,
  totalColumns,
  rowOffset = 0,
}: {
  profile: DatasetSummary["missingness"];
  totalColumns: number;
  rowOffset?: number;
}) {
  return (
    <div className="missing-map-wrap">
      <div
        className="missing-map"
        style={{
          gridTemplateColumns: `repeat(${profile.columns.length}, minmax(3px, 1fr))`,
        }}
      >
        {profile.sampled_rows.flatMap((row, rowIndex) =>
          row.map((missing, columnIndex) => (
            <i
              key={`${rowIndex}-${columnIndex}`}
              className={missing ? "is-missing" : ""}
              title={`Sample row ${rowOffset + rowIndex + 1}, ${profile.columns[columnIndex]}: ${missing ? "missing" : "present"}`}
            />
          )),
        )}
      </div>
      <div className="missing-map-labels">
        <span>{profile.sampled_rows.length} sampled rows</span>
        <span>
          {profile.columns.length} of {totalColumns} columns
        </span>
      </div>
    </div>
  );
}
export function ScatterMatrix({
  profile,
  color = "#9b8afb",
  domains,
  compact = false,
}: {
  profile: NonNullable<DatasetSummary["pairplot"]>;
  color?: string;
  domains?: [number, number][];
  compact?: boolean;
}) {
  const columns = profile.columns;
  const ranges = columns.map((_, index) => {
    if (domains?.[index])
      return { min: domains[index][0], max: domains[index][1] };
    const values = profile.values
      .map((row) => row[index])
      .filter(
        (value): value is number => value != null && Number.isFinite(value),
      );
    return { min: Math.min(...values), max: Math.max(...values) };
  });
  const size = 100;
  const pad = 7;
  return (
    <>
      {!compact && (
        <div className="panel-heading">
          <div>
            <h2>Feature pairplot</h2>
            <p>
              {profile.values.length} aligned row samples · first{" "}
              {columns.length} numeric columns
            </p>
          </div>
          <span className="preview-tag">SCATTER MATRIX</span>
        </div>
      )}
      <div
        className={`scatter-matrix ${compact ? "eda-compact-matrix" : ""}`}
        style={{
          gridTemplateColumns: `repeat(${columns.length}, minmax(${compact ? 0 : 65}px, 1fr))`,
          ...(compact
            ? { gridTemplateRows: `repeat(${columns.length}, minmax(0, 1fr))` }
            : {}),
        }}
      >
        {columns.flatMap((yName, yIndex) =>
          columns.map((xName, xIndex) => {
            const xRange = ranges[xIndex];
            const yRange = ranges[yIndex];
            const points = profile.values
              .map((row, index) => ({ x: row[xIndex], y: row[yIndex], index }))
              .filter(
                (point): point is { x: number; y: number; index: number } =>
                  point.x != null &&
                  point.y != null &&
                  Number.isFinite(point.x) &&
                  Number.isFinite(point.y),
              );
            return (
              <div className="scatter-cell" key={`${yName}-${xName}`}>
                <svg
                  viewBox={`0 0 ${size} ${size}`}
                  role="img"
                  aria-label={`${yName} by ${xName}`}
                >
                  {xIndex === yIndex ? (
                    <text x="50" y="55" textAnchor="middle">
                      {xName}
                    </text>
                  ) : (
                    points.map(({ x, y, index }) => {
                      const px =
                        xRange.max === xRange.min
                          ? size / 2
                          : pad +
                            ((x - xRange.min) / (xRange.max - xRange.min)) *
                              (size - pad * 2);
                      const py =
                        yRange.max === yRange.min
                          ? size / 2
                          : size -
                            pad -
                            ((y - yRange.min) / (yRange.max - yRange.min)) *
                              (size - pad * 2);
                      return (
                        <circle
                          key={index}
                          cx={px}
                          cy={py}
                          r="1.5"
                          style={{ fill: color }}
                        />
                      );
                    })
                  )}
                </svg>
                {yIndex === columns.length - 1 && <small>{xName}</small>}
                {xIndex === 0 && yIndex !== xIndex && <label>{yName}</label>}
              </div>
            );
          }),
        )}
      </div>
    </>
  );
}
