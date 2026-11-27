export const colors = [
  "#a99bff",
  "#72dbc8",
  "#ffa982",
  "#79b9ff",
  "#f4da86",
  "#f497bd",
  "#a8e277",
  "#c99df3",
  "#ef8c90",
  "#8be0ff",
  "#d9b48c",
  "#87a2ee",
  "#d9a9c1",
  "#a5d4a8",
  "#e4a6fb",
  "#8acdb0",
  "#e8b76a",
  "#92aae8",
  "#f08969",
  "#c7e06c",
];
export const formatNumber = (value: number) =>
  new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 }).format(
    value,
  );

const formatTick = (value: number) =>
  new Intl.NumberFormat(undefined, {
    maximumSignificantDigits: 3,
    notation:
      value !== 0 && (Math.abs(value) < 0.001 || Math.abs(value) >= 100000)
        ? "scientific"
        : "standard",
  }).format(value);

function axis(values: number[]) {
  const scale = Math.max(...values.map(Math.abs)) || 1;
  const normalized = values.map((value) => value / scale);
  const min = Math.min(...normalized),
    max = Math.max(...normalized);
  const start = min === max ? min - 0.25 : min;
  const end = min === max ? max + 0.25 : max;
  return {
    position: (value: number) => (value / scale - start) / (end - start),
    ticks: [0, 0.25, 0.5, 0.75, 1].map((fraction) => ({
      fraction,
      label: formatTick((start + fraction * (end - start)) * scale),
    })),
  };
}

export function Scatter({
  title,
  x,
  y,
  xLabel,
  yLabel,
  labels,
  pointLabels,
  reference,
}: {
  title: string;
  x: number[];
  y: number[];
  xLabel: string;
  yLabel: string;
  labels?: number[];
  pointLabels?: string[];
  reference?: "identity" | "zero";
}) {
  if (!x.length) return null;
  const xAxis = axis(reference === "identity" ? [...x, ...y] : x);
  const yAxis =
    reference === "identity"
      ? xAxis
      : axis(reference === "zero" ? [...y, 0] : y);
  const left = 74,
    top = 15,
    width = 380,
    height = 176;
  const bottom = top + height;
  return (
    <figure className="ml-chart">
      <figcaption>
        <strong>{title}</strong>
        <small>{x.length.toLocaleString()} test points</small>
      </figcaption>
      <svg
        viewBox="0 0 480 238"
        role="img"
        aria-label={title + ", " + xLabel + " by " + yLabel}
      >
        {yAxis.ticks.map(({ fraction, label }) => (
          <g key={fraction}>
            <line
              className="ml-gridline"
              x1={left}
              x2={left + width}
              y1={bottom - fraction * height}
              y2={bottom - fraction * height}
            />
            <text
              x={left - 8}
              y={bottom - fraction * height + 4}
              textAnchor="end"
            >
              {label}
            </text>
          </g>
        ))}
        {xAxis.ticks.map(({ fraction, label }) => (
          <g key={fraction}>
            <line
              className="ml-gridline"
              y1={top}
              y2={bottom}
              x1={left + fraction * width}
              x2={left + fraction * width}
            />
            <text
              x={left + fraction * width}
              y={bottom + 15}
              textAnchor="middle"
            >
              {label}
            </text>
          </g>
        ))}
        {reference === "identity" && (
          <line
            className="ml-reference"
            x1={left}
            y1={bottom}
            x2={left + width}
            y2={top}
          />
        )}
        {reference === "zero" && (
          <line
            className="ml-reference"
            x1={left}
            x2={left + width}
            y1={bottom - yAxis.position(0) * height}
            y2={bottom - yAxis.position(0) * height}
          />
        )}
        {x.map((value, index) => (
          <circle
            key={index}
            cx={left + xAxis.position(value) * width}
            cy={bottom - yAxis.position(y[index]) * height}
            r="2.8"
            fill={colors[(labels?.[index] ?? 0) % colors.length]}
            fillOpacity="0.72"
          >
            <title>{`${xLabel}: ${formatNumber(value)} · ${yLabel}: ${formatNumber(y[index])}${pointLabels?.[index] ? " · " + pointLabels[index] : ""}`}</title>
          </circle>
        ))}
        <text
          className="ml-axis-title"
          x={left + width / 2}
          y="231"
          textAnchor="middle"
        >
          {xLabel}
        </text>
        <text
          className="ml-axis-title"
          transform="rotate(-90 13 104)"
          x="13"
          y="104"
          textAnchor="middle"
        >
          {yLabel}
        </text>
      </svg>
      {reference && (
        <p className="ml-muted">
          {reference === "identity"
            ? "Dashed line · perfect prediction"
            : "Dashed line · zero residual"}
        </p>
      )}
    </figure>
  );
}

export function CountBars({
  title,
  detail,
  bars,
}: {
  title: string;
  detail: string;
  bars: { label: string; count: number; color?: string }[];
}) {
  const peak = Math.max(1, ...bars.map(({ count }) => count));
  return (
    <figure className="ml-chart">
      <figcaption>
        <strong>{title}</strong>
        <small>{detail}</small>
      </figcaption>
      <ul className="ml-count-bars" aria-label={title} tabIndex={0}>
        {bars.map(({ label, count, color }, index) => (
          <li key={index}>
            <span title={label}>{label}</span>
            <span className="ml-bar-track" aria-hidden="true">
              <span
                style={{
                  width: `${(100 * count) / peak}%`,
                  background: color ?? colors[0],
                }}
              />
            </span>
            <strong>
              {Number.isInteger(count)
                ? count.toLocaleString()
                : formatNumber(count)}
            </strong>
          </li>
        ))}
      </ul>
    </figure>
  );
}
