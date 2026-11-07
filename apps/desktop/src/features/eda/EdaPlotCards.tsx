import { useState } from "react";
import type { CatalogDataset, PlotCoverage } from "../../shared/native/types";
import { EdaCard, EdaEmpty, EdaPager, EdaSelect } from "./EdaCard";
import {
  availableColumns,
  numericType,
  PLOT_COLORS,
  finiteDomain,
} from "./exploration";
import {
  CategoryPlot,
  CorrelationMatrices,
  CorrelationPlot,
  MissingnessPlot,
  NumericDistributionPlot,
  ParallelPlot,
  ScatterPlot,
} from "./ExplorationCharts";
import { ScatterMatrix } from "./EdaCharts";
import { FullDensityPlot } from "./FullDensityPlot";
import {
  scatterKey,
  type PlotDensityState,
  type PlotScatterState,
} from "./exploration";

function Legend({
  datasets,
  colors,
}: {
  datasets: CatalogDataset[];
  colors: string[];
}) {
  return (
    <div className="eda-plot-legend" aria-label="Plot datasets">
      {datasets.map((dataset, index) => (
        <span
          key={dataset.source_id}
          title={`${dataset.alias} · ${dataset.row_count.toLocaleString()} total rows · ${dataset.coverage === "full" ? "all rows used" : `${dataset.sampling.sampled_rows.toLocaleString()} sampled`}`}
        >
          <i style={{ background: colors[index] }} />
          {dataset.alias}
          <small>
            n=
            {(dataset.coverage === "full"
              ? dataset.row_count
              : dataset.sampling.sampled_rows
            ).toLocaleString()}
          </small>
        </span>
      ))}
    </div>
  );
}
function useDatasetPage(datasets: CatalogDataset[], size: number) {
  const [offset, setOffset] = useState(0);
  const start = Math.min(
    Math.floor(offset / size) * size,
    Math.max(0, Math.ceil(datasets.length / size) - 1) * size,
  );
  return {
    start,
    setOffset,
    visible: datasets.slice(start, start + size),
    colors: datasets
      .slice(start, start + size)
      .map((_, index) => PLOT_COLORS[(start + index) % PLOT_COLORS.length]),
  };
}
export function DistributionCard({
  datasets,
  coverage,
  scatter,
  onScatter,
}: {
  datasets: CatalogDataset[];
  coverage: PlotCoverage;
  scatter: PlotScatterState;
  onScatter: (x: string, y: string, sourceIds: string[]) => void;
}) {
  const [view, setView] = useState("Histogram"),
    [selection, setSelection] = useState(""),
    [categoryOffset, setCategoryOffset] = useState(0),
    [second, setSecond] = useState("");
  const categorical = view === "Category frequencies",
    missing = view === "Missingness";
  const columns = availableColumns(datasets, (dataset) =>
    dataset.columns
      .filter(
        (column) => categorical || missing || numericType(column.data_type),
      )
      .map((column) => column.name),
  );
  const name = columns.includes(selection) ? selection : (columns[0] ?? "");
  const { start, setOffset, visible, colors } = useDatasetPage(datasets, 6);
  const isScatter = view === "Scatter plot";
  const y =
    columns.includes(second) && second !== name
      ? second
      : (columns.find((column) => column !== name) ?? "");
  const sourceIds = visible.map((dataset) => dataset.source_id);
  const key = scatterKey(name, y, coverage, sourceIds);
  const scatterMatches = scatter.status !== "idle" && scatter.key === key;
  const scatterReport =
    scatter.status === "ready" && scatterMatches ? scatter.report : null;
  const requestScatter = (x = name, nextY = y, ids = sourceIds) => {
    if (x && nextY && ids.length) onScatter(x, nextY, ids);
  };
  const categories = [
    ...new Set(
      visible.flatMap(
        (dataset) =>
          dataset.columns
            .find((column) => column.name === name)
            ?.value_counts.map((value) => value.value) ?? [],
      ),
    ),
  ];
  const categoryStart = Math.min(
    categoryOffset,
    Math.max(0, Math.ceil(categories.length / 6) - 1) * 6,
  );
  const unavailable = visible.filter(
    (dataset) => !dataset.columns.some((column) => column.name === name),
  ).length;
  return (
    <EdaCard
      title="Distributions"
      subtitle={
        datasets.length > 1
          ? "Compare dataset shapes on shared axes"
          : "Explore shape, spread, categories and missing values"
      }
      badge={
        missing ? "EXACT NULLS" : coverage === "full" ? "FULL DATA" : "SAMPLED"
      }
    >
      <div className="eda-controls">
        <EdaSelect
          label={isScatter ? "Scatter X feature" : "Distribution column"}
          value={name}
          onChange={(value) => {
            setSelection(value);
            setCategoryOffset(0);
            if (isScatter) {
              const nextY =
                y === value
                  ? (columns.find((column) => column !== value) ?? "")
                  : y;
              setSecond(nextY);
              requestScatter(value, nextY);
            }
          }}
        >
          {columns.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </EdaSelect>
        <EdaSelect
          label="Distribution view"
          value={view}
          onChange={(value) => {
            setView(value);
            setCategoryOffset(0);
            if (value === "Scatter plot") {
              const numeric = availableColumns(datasets, (dataset) =>
                dataset.columns
                  .filter((column) => numericType(column.data_type))
                  .map((column) => column.name),
              );
              const nextX = numeric.includes(name) ? name : (numeric[0] ?? "");
              const nextY =
                numeric.includes(second) && second !== nextX
                  ? second
                  : (numeric.find((column) => column !== nextX) ?? "");
              setSelection(nextX);
              setSecond(nextY);
              requestScatter(nextX, nextY);
            }
          }}
        >
          {[
            "Histogram",
            "Scatter plot",
            "Density (binned)",
            "Cumulative distribution",
            "Box plot",
            "Violin (binned)",
            "Quantile profile",
            "Category frequencies",
            "Missingness",
          ].map((view) => (
            <option key={view}>{view}</option>
          ))}
        </EdaSelect>
        {isScatter && (
          <EdaSelect
            label="Scatter Y feature"
            value={y}
            onChange={(value) => {
              setSecond(value);
              requestScatter(name, value);
            }}
          >
            {columns.map((column) => (
              <option key={column} disabled={column === name}>
                {column}
              </option>
            ))}
          </EdaSelect>
        )}
      </div>
      <Legend datasets={visible} colors={colors} />
      <div className="eda-expanded-plot">
        {!name ? (
          <EdaEmpty text="No compatible columns to chart." />
        ) : isScatter ? (
          !y ? (
            <EdaEmpty text="Choose two numeric features for a scatter plot." />
          ) : scatterReport ? (
            scatterReport.datasets.some(
              (dataset) => dataset.plotted_rows > 0,
            ) ? (
              <img
                className="eda-native-scatter"
                src={`data:image/png;base64,${scatterReport.png_base64}`}
                width={scatterReport.width}
                height={scatterReport.height}
                alt={`${coverage === "full" ? "Full-data" : "Sample"} scatter plot of ${name} and ${y}`}
              />
            ) : (
              <EdaEmpty
                text={
                  scatterReport.failures
                    .map((failure) => `${failure.alias}: ${failure.message}`)
                    .join(" · ") ||
                  "No finite paired observations for these features."
                }
              />
            )
          ) : (
            <div className="eda-density-empty">
              <EdaEmpty
                text={
                  scatterMatches && scatter.status === "loading"
                    ? "Rendering scatter plot…"
                    : scatterMatches && scatter.status === "error"
                      ? scatter.message
                      : "Build a scatter plot with the selected numeric features."
                }
              />
              <button
                className="button secondary small"
                disabled={scatterMatches && scatter.status === "loading"}
                onClick={() => requestScatter()}
              >
                Build scatter plot
              </button>
            </div>
          )
        ) : categorical ? (
          <CategoryPlot
            datasets={visible}
            colors={colors}
            name={name}
            categories={categories.slice(categoryStart, categoryStart + 6)}
          />
        ) : missing ? (
          <MissingnessPlot datasets={visible} colors={colors} name={name} />
        ) : (
          <NumericDistributionPlot
            datasets={visible}
            colors={colors}
            name={name}
            view={view}
            compare={datasets.length > 1}
          />
        )}
      </div>
      {categorical && categories.length > 6 && (
        <EdaPager
          label="Plot categories"
          offset={categoryStart}
          size={6}
          total={categories.length}
          onPage={setCategoryOffset}
        />
      )}
      <p
        className="eda-footnote"
        title={
          isScatter
            ? scatterReport?.failures
                .map((failure) => `${failure.alias}: ${failure.message}`)
                .join(" · ") ||
              "Common axes across displayed datasets. Full mode draws every finite pair; overlapping points share pixels."
            : categorical
              ? "Only the top categories are retained. A missing bar is not necessarily zero."
              : coverage === "full"
                ? "All rows contribute to histograms and exact quantiles. Density, CDF and violins use full-data bins."
                : "Histograms, density, CDF, violins and quantiles describe bounded samples. Missingness uses exact dataset counts."
        }
      >
        {unavailable
          ? `${unavailable} displayed datasets lack this feature. `
          : ""}
        {isScatter
          ? `${coverage === "full" ? "All finite source pairs" : "Up to 300 paired observations per dataset · seed 42"}${scatterReport ? ` · ${scatterReport.datasets.reduce((total, dataset) => total + dataset.plotted_rows, 0).toLocaleString()} plotted${scatterReport.failures.length ? ` · ${scatterReport.failures.length} unavailable` : ""}` : ""}`
          : categorical
            ? `Top ${coverage === "full" ? "full-data" : "sample"} categories · absent bars may be outside the retained top values`
            : missing
              ? "Missing percentages use complete dataset counts"
              : coverage === "full"
                ? "All rows · exact quantiles · density, CDF and violins derived from full-data bins"
                : datasets.length > 1
                  ? "Histogram heights use % of finite sample · density, CDF and violins use retained bins"
                  : "Density, CDF and violins are derived from retained histogram bins"}
      </p>
      {datasets.length > 6 && (
        <EdaPager
          label="Distribution datasets"
          offset={start}
          size={6}
          total={datasets.length}
          onPage={(offset) => {
            setOffset(offset);
            if (isScatter)
              requestScatter(
                name,
                y,
                datasets
                  .slice(offset, offset + 6)
                  .map((dataset) => dataset.source_id),
              );
          }}
        />
      )}
    </EdaCard>
  );
}

export function RelationshipsCard({
  datasets,
  coverage,
  density,
  onDensity,
}: {
  datasets: CatalogDataset[];
  coverage: PlotCoverage;
  density: PlotDensityState;
  onDensity: (x: string, y: string) => void;
}) {
  const [view, setView] = useState("Correlation"),
    [first, setFirst] = useState(""),
    [second, setSecond] = useState(""),
    [third, setThird] = useState(""),
    [featureOffset, setFeatureOffset] = useState(0);
  const full = coverage === "full",
    correlation = view === "Correlation" || view === "Correlation matrix",
    matrix = view === "Correlation matrix",
    parallel = view === "Parallel coordinates",
    sequence = view === "Sample sequence";
  const columns = availableColumns(datasets, (dataset) =>
    correlation
      ? (dataset.correlation?.columns ?? [])
      : full
        ? dataset.columns
            .filter((column) => numericType(column.data_type))
            .map((column) => column.name)
        : (dataset.pairplot?.columns ?? []),
  );
  const x = columns.includes(first) ? first : (columns[0] ?? ""),
    y =
      columns.includes(second) && second !== x
        ? second
        : (columns.find((name) => name !== x) ?? ""),
    z =
      columns.includes(third) && third !== x && third !== y
        ? third
        : (columns.find((name) => name !== x && name !== y) ?? "");
  const size = matrix || view === "Pairplot" ? 4 : 6;
  const { start, setOffset, visible, colors } = useDatasetPage(datasets, size);
  const featureStart = Math.min(
      featureOffset,
      Math.max(0, Math.ceil(columns.length / 4) - 1) * 4,
    ),
    names = columns.slice(featureStart, featureStart + 4);
  const unsupported = visible.filter((dataset) => {
    const retained = correlation
      ? dataset.correlation?.columns
      : full
        ? dataset.columns
            .filter((column) => numericType(column.data_type))
            .map((column) => column.name)
        : dataset.pairplot?.columns;
    return (matrix || parallel ? names : [x, ...(sequence ? [] : [y])]).some(
      (name) => !retained?.includes(name),
    );
  }).length;
  const readyDensity =
    density.status === "ready" &&
    density.report.x === x &&
    density.report.y === y
      ? density.report
      : null;
  const pairDomains = [x, y].map((name) =>
    finiteDomain(
      visible.flatMap((dataset) => {
        const index = dataset.pairplot?.columns.indexOf(name) ?? -1;
        return index < 0
          ? []
          : dataset.pairplot!.values.flatMap((row) =>
              row[index] === null ? [] : [row[index]],
            );
      }),
    ),
  );
  return (
    <EdaCard
      title="Relationships"
      subtitle={
        datasets.length > 1
          ? "Compare relationships without joining unrelated rows"
          : "Explore paired observations and multivariate structure"
      }
      badge={full ? "FULL DATA" : "BOUNDED SAMPLE"}
    >
      <div className="eda-controls">
        <EdaSelect
          label="Relationship view"
          value={view}
          onChange={(value) => {
            setView(value);
            setFeatureOffset(0);
            if (full && value === "Scatter density" && x && y) onDensity(x, y);
          }}
        >
          {(full
            ? ["Correlation", "Correlation matrix", "Scatter density"]
            : [
                "Correlation",
                "Correlation matrix",
                "Scatter plot",
                "Bubble plot",
                "Pairplot",
                "Parallel coordinates",
                "Sample sequence",
              ]
          ).map((view) => (
            <option key={view}>{view}</option>
          ))}
        </EdaSelect>
        {!matrix && !parallel && (
          <EdaSelect
            label="First feature"
            value={x}
            onChange={(value) => {
              setFirst(value);
              const nextY =
                y === value
                  ? (columns.find((name) => name !== value) ?? "")
                  : y;
              if (full && view === "Scatter density" && nextY)
                onDensity(value, nextY);
            }}
          >
            {columns.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </EdaSelect>
        )}
        {!matrix && !parallel && !sequence && (
          <EdaSelect
            label="Second feature"
            value={y}
            onChange={(value) => {
              setSecond(value);
              if (full && view === "Scatter density" && x) onDensity(x, value);
            }}
          >
            {columns.map((name) => (
              <option key={name} disabled={name === x}>
                {name}
              </option>
            ))}
          </EdaSelect>
        )}
        {view === "Bubble plot" && (
          <EdaSelect label="Bubble size feature" value={z} onChange={setThird}>
            {columns.map((name) => (
              <option key={name} disabled={name === x || name === y}>
                {name}
              </option>
            ))}
          </EdaSelect>
        )}
      </div>
      <Legend datasets={visible} colors={colors} />
      <div className="eda-expanded-plot">
        {!columns.length || (!sequence && columns.length < 2) ? (
          <EdaEmpty text="At least two retained numeric features are needed." />
        ) : matrix ? (
          <CorrelationMatrices datasets={visible} names={names} />
        ) : parallel ? (
          <ParallelPlot datasets={visible} colors={colors} names={names} />
        ) : view === "Correlation" ? (
          <CorrelationPlot datasets={visible} colors={colors} x={x} y={y} />
        ) : view === "Scatter density" ? (
          readyDensity ? (
            <FullDensityPlot
              report={readyDensity}
              datasets={visible}
              colors={colors}
            />
          ) : (
            <div className="eda-density-empty">
              <EdaEmpty
                text={
                  density.status === "loading"
                    ? "Reading all rows to build the density grid…"
                    : density.status === "error"
                      ? density.message
                      : "Compute a density grid using every finite pair in the source."
                }
              />
              <button
                className="button secondary small"
                disabled={density.status === "loading"}
                onClick={() => onDensity(x, y)}
              >
                Build full density
              </button>
            </div>
          )
        ) : view === "Pairplot" ? (
          <div className="eda-plot-matrices">
            {visible.map((dataset, index) => {
              const plot = dataset.pairplot,
                a = plot?.columns.indexOf(x) ?? -1,
                b = plot?.columns.indexOf(y) ?? -1;
              return (
                <div className="eda-mini-pairplot" key={dataset.source_id}>
                  <strong title={dataset.alias}>{dataset.alias}</strong>
                  {plot && a >= 0 && b >= 0 ? (
                    <ScatterMatrix
                      color={colors[index]}
                      domains={pairDomains}
                      profile={{
                        columns: [x, y],
                        values: plot.values.map((row) => [row[a], row[b]]),
                      }}
                    />
                  ) : (
                    <EdaEmpty text="These paired features are unavailable." />
                  )}
                </div>
              );
            })}
          </div>
        ) : view === "Bubble plot" && !z ? (
          <EdaEmpty text="A bubble plot needs three retained numeric features." />
        ) : (
          <ScatterPlot
            datasets={visible}
            colors={colors}
            x={x}
            y={y}
            z={view === "Bubble plot" ? z : undefined}
            sequence={sequence}
          />
        )}
      </div>
      {(matrix || parallel) && columns.length > 4 && (
        <EdaPager
          label="Relationship features"
          offset={featureStart}
          size={4}
          total={columns.length}
          onPage={setFeatureOffset}
        />
      )}
      <p
        className="eda-footnote"
        title={
          full
            ? readyDensity?.failures
                .map((failure) => `${failure.alias}: ${failure.message}`)
                .join(" · ") ||
              "All rows contribute to correlations and density counts. Full density grids aggregate all finite pairs; no sample is substituted."
            : "Correlation uses up to 32 numeric features of the full bounded reservoir. Point plots use at most 300 aligned observations across the first 32 numeric features. Sequence order is retained sample order, not source order or time."
        }
      >
        {unsupported
          ? `${unsupported} displayed datasets lack selected features. `
          : ""}
        {full
          ? correlation
            ? "Pearson correlation · all finite source pairs · first 32 numeric features"
            : readyDensity
              ? `${readyDensity.grids.reduce((total, grid) => total + grid.paired_rows, 0).toLocaleString()} full-data pairs · 40 × 40 cells per dataset${readyDensity.failures.length ? ` · ${readyDensity.failures.length} unavailable` : ""}`
              : "Full density includes all pairs; switch to Sample for individual point plots"
          : correlation
            ? "Pearson correlations use finite paired sample observations"
            : sequence
              ? "Retained sample order · not source-row order or time"
              : "Up to 300 aligned observations · first 32 numeric features · no row joins"}
      </p>
      {datasets.length > size && (
        <EdaPager
          label="Relationship datasets"
          offset={start}
          size={size}
          total={datasets.length}
          onPage={setOffset}
        />
      )}
    </EdaCard>
  );
}
