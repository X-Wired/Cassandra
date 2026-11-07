import type { ReactNode } from "react";
import type { CatalogDataset, ColumnProfile } from "../../shared/native/types";
import { EdaEmpty, fmt } from "./EdaCard";
import { finiteDomain, plotNumber } from "./exploration";

const W = 640,
  H = 380,
  L = 62,
  R = 20,
  T = 25,
  B = 42;
const scale = (
  value: number,
  domain: [number, number],
  low: number,
  high: number,
) => low + ((value - domain[0]) / (domain[1] - domain[0])) * (high - low);
type Series = { dataset: CatalogDataset; color: string; column: ColumnProfile };
export function PlotSvg({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <svg
      className="eda-plot-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={label}
    >
      {children}
    </svg>
  );
}
function Axes({
  x,
  y,
  xLabel,
  yLabel,
}: {
  x: [number, number];
  y: [number, number];
  xLabel: string;
  yLabel: string;
}) {
  return (
    <g className="eda-plot-axes">
      {[0, 0.25, 0.5, 0.75, 1].map((fraction) => (
        <g key={fraction}>
          <line
            x1={L}
            x2={W - R}
            y1={T + fraction * (H - B - T)}
            y2={T + fraction * (H - B - T)}
          />
          <text x={L - 8} y={T + fraction * (H - B - T) + 4} textAnchor="end">
            {plotNumber(y[1] - fraction * (y[1] - y[0]))}
          </text>
          <text
            x={L + fraction * (W - R - L)}
            y={H - B + 18}
            textAnchor="middle"
          >
            {plotNumber(x[0] + fraction * (x[1] - x[0]))}
          </text>
        </g>
      ))}
      <text x={(L + W - R) / 2} y={H - 4} textAnchor="middle">
        {xLabel}
      </text>
      <text x={L} y={12}>
        {yLabel}
      </text>
    </g>
  );
}
export function NumericDistributionPlot({
  datasets,
  colors,
  name,
  view,
  compare,
}: {
  datasets: CatalogDataset[];
  colors: string[];
  name: string;
  view: string;
  compare: boolean;
}) {
  const full = datasets[0]?.coverage === "full";
  const series: Series[] = datasets.flatMap((dataset, index) => {
    const column = dataset.columns.find((column) => column.name === name);
    return column ? [{ dataset, color: colors[index], column }] : [];
  });
  if (!series.length)
    return (
      <EdaEmpty text="This feature is unavailable in the displayed datasets." />
    );
  if (view === "Box plot") {
    const ready = series.filter(
      ({ column }) =>
        column.min !== null &&
        column.max !== null &&
        column.q25 !== null &&
        column.median !== null &&
        column.q75 !== null,
    );
    const domain = finiteDomain(
      ready.flatMap(({ column }) => [column.min!, column.max!]),
    );
    return ready.length ? (
      <PlotSvg label={`${full ? "Full-data" : "Sample"} box plots for ${name}`}>
        <Axes
          x={domain}
          y={[0, 1]}
          xLabel={name}
          yLabel={
            full
              ? "Full-data five-number summaries"
              : "Sample five-number summaries"
          }
        />
        {ready.map(({ column, color, dataset }, index) => {
          const y = T + ((index + 0.5) * (H - B - T)) / ready.length,
            x = (value: number) => scale(value, domain, L, W - R);
          return (
            <g key={dataset.source_id}>
              <line
                x1={x(column.min!)}
                x2={x(column.max!)}
                y1={y}
                y2={y}
                stroke={color}
              />
              <rect
                x={x(column.q25!)}
                width={Math.max(1, x(column.q75!) - x(column.q25!))}
                y={y - 15}
                height={30}
                fill={color}
                fillOpacity=".25"
                stroke={color}
              />
              {[column.min!, column.median!, column.max!].map(
                (value, index) => (
                  <line
                    key={index}
                    x1={x(value)}
                    x2={x(value)}
                    y1={y - 18}
                    y2={y + 18}
                    stroke={color}
                    strokeWidth="2"
                  />
                ),
              )}
              <title>{`${dataset.alias}: min ${fmt(column.min)}, Q1 ${fmt(column.q25)}, median ${fmt(column.median)}, Q3 ${fmt(column.q75)}, max ${fmt(column.max)}`}</title>
            </g>
          );
        })}
      </PlotSvg>
    ) : (
      <EdaEmpty text="No finite quantiles are available." />
    );
  }
  if (view === "Quantile profile") {
    const ready = series.map((entry) => ({
      ...entry,
      values: [
        entry.column.min,
        entry.column.q25,
        entry.column.median,
        entry.column.q75,
        entry.column.max,
      ],
    }));
    const domain = finiteDomain(
      ready.flatMap(({ values }) =>
        values.filter((value): value is number => value !== null),
      ),
    );
    return (
      <PlotSvg
        label={`${full ? "Full-data" : "Sample"} quantile profiles for ${name}`}
      >
        <Axes
          x={[0, 100]}
          y={domain}
          xLabel="Percentile · min, Q1, median, Q3, max"
          yLabel={name}
        />
        {ready.map(({ dataset, color, values }) => (
          <g key={dataset.source_id}>
            <polyline
              fill="none"
              stroke={color}
              strokeWidth="2"
              points={values
                .flatMap((value, index) =>
                  value === null
                    ? []
                    : [
                        `${scale(index, [0, 4], L, W - R)},${scale(value, domain, H - B, T)}`,
                      ],
                )
                .join(" ")}
            />
            {values.map((value, index) =>
              value === null ? null : (
                <circle
                  key={index}
                  cx={scale(index, [0, 4], L, W - R)}
                  cy={scale(value, domain, H - B, T)}
                  r="4"
                  fill={color}
                >
                  <title>{`${dataset.alias}: ${index * 25}% = ${value}`}</title>
                </circle>
              ),
            )}
          </g>
        ))}
      </PlotSvg>
    );
  }
  const ready = series.filter(
    ({ column }) =>
      column.histogram &&
      column.histogram.edges.length === column.histogram.counts.length + 1 &&
      column.histogram.counts.some((count) => count > 0),
  );
  if (!ready.length)
    return <EdaEmpty text="No finite histogram observations are available." />;
  const domain = finiteDomain(
    ready.flatMap(({ column }) => column.histogram!.edges),
  );
  const density = view === "Density (binned)",
    cumulative = view === "Cumulative distribution",
    violin = view === "Violin (binned)";
  const normalized = compare || density || cumulative;
  const bins = ready.map((entry) => {
    const hist = entry.column.histogram!,
      total = hist.counts.reduce((sum, count) => sum + count, 0);
    let running = 0;
    return {
      ...entry,
      bins: hist.counts.map((count, index) => {
        running += count;
        const lo = hist.edges[index],
          hi = hist.edges[index + 1];
        return {
          lo,
          hi,
          count,
          value: cumulative
            ? running / total
            : density
              ? count / total / Math.max(Number.EPSILON, hi - lo)
              : normalized
                ? (count / total) * 100
                : count,
        };
      }),
    };
  });
  const max = Math.max(
    Number.EPSILON,
    ...bins.flatMap((entry) => entry.bins.map((bin) => bin.value)),
  );
  if (violin)
    return (
      <PlotSvg label={`Binned violin plots for ${name}`}>
        <Axes
          x={[0, ready.length]}
          y={domain}
          xLabel="One violin per displayed dataset"
          yLabel={name}
        />
        {bins.map(({ dataset, color, bins }, index) => {
          const center = L + ((index + 0.5) * (W - R - L)) / ready.length,
            maxCount = Math.max(...bins.map((bin) => bin.count), 1),
            half = ((W - R - L) / ready.length) * 0.4;
          const right = bins.map(
              (bin) =>
                `${center + (bin.count / maxCount) * half},${scale((bin.lo + bin.hi) / 2, domain, H - B, T)}`,
            ),
            left = [...bins]
              .reverse()
              .map(
                (bin) =>
                  `${center - (bin.count / maxCount) * half},${scale((bin.lo + bin.hi) / 2, domain, H - B, T)}`,
              );
          return (
            <polygon
              key={dataset.source_id}
              points={[...right, ...left].join(" ")}
              fill={color}
              fillOpacity=".3"
              stroke={color}
            >
              <title>
                {dataset.alias} · shape from retained histogram bins
              </title>
            </polygon>
          );
        })}
      </PlotSvg>
    );
  return (
    <PlotSvg label={`${view} for ${name}`}>
      <Axes
        x={domain}
        y={[0, cumulative ? 1 : max]}
        xLabel={name}
        yLabel={
          cumulative
            ? "Cumulative fraction (binned)"
            : density
              ? "Probability density (binned)"
              : normalized
                ? full
                  ? "% of finite source rows"
                  : "% of finite sample"
                : full
                  ? "Full-data count"
                  : "Sample count"
        }
      />
      {bins.map(({ dataset, color, bins }) =>
        cumulative || density ? (
          <polyline
            key={dataset.source_id}
            points={(cumulative
              ? [
                  `${scale(bins[0].lo, domain, L, W - R)},${H - B}`,
                  ...bins.map(
                    (bin) =>
                      `${scale(bin.hi, domain, L, W - R)},${scale(bin.value, [0, max], H - B, T)}`,
                  ),
                ]
              : bins.flatMap((bin) => [
                  `${scale((bin.lo + bin.hi) / 2, domain, L, W - R)},${scale(bin.value, [0, max], H - B, T)}`,
                ])
            ).join(" ")}
            stroke={color}
            strokeWidth="2"
            fill="none"
          >
            <title>{dataset.alias}</title>
          </polyline>
        ) : (
          <g key={dataset.source_id}>
            {bins.map((bin, index) => (
              <rect
                key={index}
                x={scale(bin.lo, domain, L, W - R)}
                width={Math.max(
                  0.5,
                  scale(bin.hi, domain, L, W - R) -
                    scale(bin.lo, domain, L, W - R) -
                    1,
                )}
                y={scale(bin.value, [0, max], H - B, T)}
                height={H - B - scale(bin.value, [0, max], H - B, T)}
                fill={color}
                fillOpacity={ready.length > 1 ? 0.25 : 0.8}
                stroke={color}
                strokeWidth=".5"
              >
                <title>{`${dataset.alias}: ${plotNumber(bin.lo)}–${plotNumber(bin.hi)} · ${bin.count} ${full ? "source" : "sample"} rows`}</title>
              </rect>
            ))}
          </g>
        ),
      )}
    </PlotSvg>
  );
}

export function CategoryPlot({
  datasets,
  colors,
  name,
  categories,
}: {
  datasets: CatalogDataset[];
  colors: string[];
  name: string;
  categories: string[];
}) {
  if (!categories.length)
    return (
      <EdaEmpty text="No retained category frequencies for this feature." />
    );
  const values = datasets.map(
    (dataset) =>
      dataset.columns.find((column) => column.name === name)?.value_counts ??
      [],
  );
  const max = Math.max(
    1,
    ...values.flatMap((list) => list.map((value) => value.count)),
  );
  return (
    <PlotSvg
      label={`Top ${datasets[0]?.coverage === "full" ? "full-data" : "sample"} categories for ${name}`}
    >
      <Axes
        x={[0, max]}
        y={[0, categories.length]}
        xLabel={
          datasets[0]?.coverage === "full"
            ? "Full-data frequency"
            : "Retained sample count"
        }
        yLabel="Top categories (not a complete frequency table)"
      />
      {categories.flatMap((category, index) =>
        datasets.map((dataset, group) => {
          const count = values[group].find(
            (value) => value.value === category,
          )?.count;
          if (count === undefined) return null;
          const slot = (H - B - T) / categories.length,
            height = Math.min(16, slot / (datasets.length + 1)),
            y = T + index * slot + group * height;
          return (
            <g key={`${dataset.source_id}-${category}`}>
              <rect
                x={L}
                y={y}
                width={scale(count, [0, max], 0, W - R - L)}
                height={height - 1}
                fill={colors[group]}
              >
                <title>{`${category} · ${dataset.alias}: ${count}`}</title>
              </rect>
            </g>
          );
        }),
      )}
      {categories.map((category, index) => (
        <text
          key={category}
          className="eda-plot-label"
          x={L + 4}
          y={T + (index * (H - B - T)) / categories.length + 11}
        >
          {category.length > 30 ? `${category.slice(0, 30)}…` : category}
        </text>
      ))}
    </PlotSvg>
  );
}

export function MissingnessPlot({
  datasets,
  colors,
  name,
}: {
  datasets: CatalogDataset[];
  colors: string[];
  name: string;
}) {
  return (
    <PlotSvg label={`Exact missing percentages for ${name}`}>
      <Axes
        x={[0, 100]}
        y={[0, datasets.length]}
        xLabel="Missing values (%) · exact"
        yLabel={name}
      />
      {datasets.map((dataset, index) => {
        const column = dataset.exact_columns.find(
            (column) => column.name === name,
          ),
          y = T + ((index + 0.2) * (H - B - T)) / datasets.length,
          height = Math.min(30, ((H - B - T) / datasets.length) * 0.6);
        if (!column) return null;
        const percentage = dataset.row_count
          ? (column.null_count / dataset.row_count) * 100
          : 0;
        return (
          <g key={dataset.source_id}>
            <rect
              x={L}
              y={y}
              height={height}
              width={scale(percentage, [0, 100], 0, W - R - L)}
              fill={colors[index]}
            />
            <text className="eda-plot-label" x={L + 6} y={y + 14}>
              {dataset.alias} ·{" "}
              {dataset.row_count
                ? `${percentage.toFixed(2)}%`
                : "N/A · empty dataset"}
              <title>{column.null_count.toLocaleString()} missing values</title>
            </text>
          </g>
        );
      })}
    </PlotSvg>
  );
}

function correlationValue(dataset: CatalogDataset, x: string, y: string) {
  const matrix = dataset.correlation,
    a = matrix?.columns.indexOf(x) ?? -1,
    b = matrix?.columns.indexOf(y) ?? -1;
  return matrix && a >= 0 && b >= 0 && matrix.defined[a]?.[b]
    ? { value: matrix.values[a][b], count: matrix.pair_counts[a][b] }
    : null;
}
export function CorrelationPlot({
  datasets,
  colors,
  x,
  y,
}: {
  datasets: CatalogDataset[];
  colors: string[];
  x: string;
  y: string;
}) {
  return (
    <PlotSvg label={`Pearson correlation of ${x} and ${y}`}>
      <Axes
        x={[-1, 1]}
        y={[0, datasets.length]}
        xLabel={`Pearson r · ${datasets[0]?.coverage === "full" ? "all finite source pairs" : "paired finite sample observations"}`}
        yLabel={`${x} × ${y}`}
      />
      {datasets.map((dataset, index) => {
        const value = correlationValue(dataset, x, y),
          center = scale(0, [-1, 1], L, W - R),
          end = scale(value?.value ?? 0, [-1, 1], L, W - R),
          top = T + ((index + 0.25) * (H - B - T)) / datasets.length;
        return (
          <g key={dataset.source_id}>
            <rect
              x={Math.min(center, end)}
              y={top}
              width={Math.abs(end - center)}
              height={Math.min(32, ((H - B - T) / datasets.length) * 0.5)}
              fill={colors[index]}
            />
            <text className="eda-plot-label" x={L + 5} y={top + 13}>
              {dataset.alias} · {value ? value.value.toFixed(3) : "N/A"}
            </text>
            <title>
              {value
                ? `${value.count.toLocaleString()} valid paired observations`
                : "No defined correlation for these features"}
            </title>
          </g>
        );
      })}
    </PlotSvg>
  );
}
export function CorrelationMatrices({
  datasets,
  names,
}: {
  datasets: CatalogDataset[];
  names: string[];
}) {
  return (
    <div className="eda-plot-matrices">
      {datasets.map((dataset) => (
        <div className="eda-mini-matrix" key={dataset.source_id}>
          <strong title={dataset.alias}>{dataset.alias}</strong>
          <svg
            viewBox="0 0 400 340"
            role="img"
            aria-label={`Correlation matrix for ${dataset.alias}`}
          >
            {names.flatMap((y, row) =>
              names.map((x, column) => {
                const value = correlationValue(dataset, x, y),
                  size = 280 / Math.max(names.length, 1),
                  color = value
                    ? `hsl(${value.value < 0 ? 345 : 200} 65% ${25 + Math.abs(value.value) * 35}%)`
                    : "#30343e";
                return (
                  <g key={`${x}-${y}`}>
                    <rect
                      x={100 + column * size}
                      y={40 + row * size}
                      width={size - 2}
                      height={size - 2}
                      rx="2"
                      fill={color}
                    />
                    <text
                      x={100 + (column + 0.5) * size}
                      y={45 + (row + 0.5) * size}
                      textAnchor="middle"
                      fill="#f0f0f6"
                      fontSize="13"
                    >
                      {value ? value.value.toFixed(2) : "N/A"}
                    </text>
                    <title>{`${x} × ${y}: ${value ? `${value.value.toFixed(4)}, ${value.count} valid pairs` : "N/A"}`}</title>
                    {row === 0 && (
                      <text
                        className="eda-plot-label"
                        x={100 + (column + 0.5) * size}
                        y="28"
                        textAnchor="middle"
                      >
                        {x.slice(0, 13)}
                      </text>
                    )}
                    {column === 0 && (
                      <text
                        className="eda-plot-label"
                        x="94"
                        y={45 + (row + 0.5) * size}
                        textAnchor="end"
                      >
                        {y.slice(0, 13)}
                      </text>
                    )}
                  </g>
                );
              }),
            )}
          </svg>
        </div>
      ))}
    </div>
  );
}

function pairedPoints(dataset: CatalogDataset, names: string[]) {
  const plot = dataset.pairplot,
    indices = names.map((name) => plot?.columns.indexOf(name) ?? -1);
  if (!plot || indices.some((index) => index < 0)) return [];
  return plot.values.flatMap((row, index) => {
    const values = indices.map((position) => row[position]);
    return values.every(
      (value): value is number => value !== null && Number.isFinite(value),
    )
      ? [{ values, index }]
      : [];
  });
}
export function ScatterPlot({
  datasets,
  colors,
  x,
  y,
  z,
  sequence = false,
}: {
  datasets: CatalogDataset[];
  colors: string[];
  x: string;
  y: string;
  z?: string;
  sequence?: boolean;
}) {
  const series = datasets.map((dataset) => ({
    dataset,
    points: pairedPoints(dataset, sequence ? [x] : z ? [x, y, z] : [x, y]),
  }));
  if (!series.some((series) => series.points.length))
    return (
      <EdaEmpty text="No aligned finite points for these features. Choose features retained in the plot sample." />
    );
  const xd = finiteDomain(
      series.flatMap((series) =>
        series.points.map((point) =>
          sequence ? point.index : point.values[0],
        ),
      ),
    ),
    yd = finiteDomain(
      series.flatMap((series) =>
        series.points.map((point) =>
          sequence ? point.values[0] : point.values[1],
        ),
      ),
    ),
    zd = finiteDomain(
      series.flatMap((series) =>
        series.points.map((point) => point.values[2] ?? 1),
      ),
    );
  return (
    <PlotSvg
      label={
        sequence
          ? `Sample sequence for ${x}`
          : `${z ? "Bubble" : "Scatter"} plot of ${x} and ${y}`
      }
    >
      <Axes
        x={xd}
        y={yd}
        xLabel={sequence ? "Retained sample index (not source order)" : x}
        yLabel={sequence ? x : y}
      />
      {series.map(({ dataset, points }, group) =>
        sequence ? (
          <polyline
            key={dataset.source_id}
            fill="none"
            stroke={colors[group]}
            strokeWidth="1.4"
            points={points
              .map(
                (point) =>
                  `${scale(point.index, xd, L, W - R)},${scale(point.values[0], yd, H - B, T)}`,
              )
              .join(" ")}
          />
        ) : (
          <g key={dataset.source_id}>
            {points.map((point) => (
              <circle
                key={point.index}
                cx={scale(point.values[0], xd, L, W - R)}
                cy={scale(point.values[1], yd, H - B, T)}
                r={z ? scale(point.values[2], zd, 2, 9) : 2.6}
                fill={colors[group]}
                fillOpacity=".55"
              >
                <title>{`${dataset.alias}: ${x}=${point.values[0]}, ${y}=${point.values[1]}${z ? `, ${z}=${point.values[2]}` : ""}`}</title>
              </circle>
            ))}
          </g>
        ),
      )}
    </PlotSvg>
  );
}
export function ParallelPlot({
  datasets,
  colors,
  names,
}: {
  datasets: CatalogDataset[];
  colors: string[];
  names: string[];
}) {
  const series = datasets.map((dataset) => ({
    dataset,
    points: pairedPoints(dataset, names),
  }));
  if (names.length < 2 || !series.some((series) => series.points.length))
    return (
      <EdaEmpty text="At least two retained numeric features with finite paired values are needed." />
    );
  const domains = names.map((_, index) =>
    finiteDomain(
      series.flatMap((series) =>
        series.points.map((point) => point.values[index]),
      ),
    ),
  );
  return (
    <PlotSvg label={`Parallel coordinates for ${names.join(", ")}`}>
      {names.map((name, index) => (
        <g key={name}>
          <line
            x1={scale(index, [0, names.length - 1], L, W - R)}
            x2={scale(index, [0, names.length - 1], L, W - R)}
            y1={T}
            y2={H - B}
            stroke="#54515f"
          />
          <text
            className="eda-plot-label"
            x={scale(index, [0, names.length - 1], L, W - R)}
            y={H - 14}
            textAnchor="middle"
          >
            {name.slice(0, 16)}
          </text>
          <text
            className="eda-plot-label"
            x={scale(index, [0, names.length - 1], L, W - R)}
            y={T - 8}
            textAnchor="middle"
          >
            {plotNumber(domains[index][1])}
          </text>
        </g>
      ))}
      {series.flatMap(({ dataset, points }, group) =>
        points.map((point) => (
          <polyline
            key={`${dataset.source_id}-${point.index}`}
            fill="none"
            stroke={colors[group]}
            strokeOpacity=".18"
            strokeWidth="1"
            points={point.values
              .map(
                (value, index) =>
                  `${scale(index, [0, names.length - 1], L, W - R)},${scale(value, domains[index], H - B, T)}`,
              )
              .join(" ")}
          >
            <title>{dataset.alias} · aligned sample observation</title>
          </polyline>
        )),
      )}
    </PlotSvg>
  );
}
