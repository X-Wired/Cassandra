import type { CatalogDataset, PlotDensity } from "../../shared/native/types";
import { EdaEmpty } from "./EdaCard";
import { finiteDomain, plotNumber } from "./exploration";

export function FullDensityPlot({
  report,
  datasets,
  colors,
}: {
  report: PlotDensity;
  datasets: CatalogDataset[];
  colors: string[];
}) {
  const grids = datasets.flatMap((dataset, index) => {
    const grid = report.grids.find(
      (grid) => grid.source_id === dataset.source_id,
    );
    return grid ? [{ grid, color: colors[index] }] : [];
  });
  if (!grids.some(({ grid }) => grid.paired_rows > 0))
    return (
      <EdaEmpty text="No finite paired observations in the full datasets for these features." />
    );
  const xd = finiteDomain(grids.flatMap(({ grid }) => grid.x_edges)),
    yd = finiteDomain(grids.flatMap(({ grid }) => grid.y_edges));
  const x = (value: number) => 65 + ((value - xd[0]) / (xd[1] - xd[0])) * 550,
    y = (value: number) => 335 - ((value - yd[0]) / (yd[1] - yd[0])) * 310;
  return (
    <svg
      className="eda-plot-svg"
      viewBox="0 0 640 380"
      role="img"
      aria-label={`Full-data density of ${report.x} and ${report.y}`}
    >
      <g className="eda-plot-axes">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <text x={65 + f * 550} y="355" textAnchor="middle">
              {plotNumber(xd[0] + f * (xd[1] - xd[0]))}
            </text>
            <text x="55" y={335 - f * 310} textAnchor="end">
              {plotNumber(yd[0] + f * (yd[1] - yd[0]))}
            </text>
          </g>
        ))}
        <text x="340" y="375" textAnchor="middle">
          {report.x} · all finite pairs
        </text>
        <text x="65" y="14">
          {report.y} · cell intensity normalized within dataset
        </text>
      </g>
      {grids.map(({ grid, color }) => {
        const max = Math.max(1, ...grid.counts.flat());
        return (
          <g key={grid.source_id}>
            {grid.counts.flatMap((row, yi) =>
              row.map((count, xi) =>
                count > 0 ? (
                  <rect
                    key={`${xi}-${yi}`}
                    x={x(grid.x_edges[xi])}
                    y={y(grid.y_edges[yi + 1])}
                    width={Math.max(
                      0.5,
                      x(grid.x_edges[xi + 1]) - x(grid.x_edges[xi]),
                    )}
                    height={Math.max(
                      0.5,
                      y(grid.y_edges[yi]) - y(grid.y_edges[yi + 1]),
                    )}
                    fill={color}
                    fillOpacity={
                      0.08 + (0.72 * Math.log1p(count)) / Math.log1p(max)
                    }
                  >
                    <title>{`${grid.alias}: ${count.toLocaleString()} rows in cell · ${grid.paired_rows.toLocaleString()} full-data pairs`}</title>
                  </rect>
                ) : null,
              ),
            )}
          </g>
        );
      })}
    </svg>
  );
}
