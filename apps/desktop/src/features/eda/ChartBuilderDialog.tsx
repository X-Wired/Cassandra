import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus, Trash2, X } from "lucide-react";
import type {
  CatalogDataset,
  ChartAggregation,
} from "../../shared/native/types";
import {
  chartColumns,
  chartIssues,
  chartSummary,
  initialChartConfig,
  isSeriesView,
  type ChartConfig,
} from "./chartConfig";

export function ChartBuilderDialog({
  initial,
  datasets,
  views,
  coverage,
  onApply,
  onClose,
}: {
  initial: ChartConfig;
  datasets: CatalogDataset[];
  views: string[];
  coverage: string;
  onApply: (config: ChartConfig) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => structuredClone(initial));
  const [search, setSearch] = useState("");
  const panel = useRef<HTMLDivElement>(null),
    close = useRef<HTMLButtonElement>(null);
  const titleId = useId(),
    helpId = useId();
  useEffect(() => {
    const previous = document.activeElement;
    const siblings = Array.from(document.body.children).filter(
      (node) => node instanceof HTMLElement && !node.contains(panel.current),
    ) as HTMLElement[];
    const inertStates = siblings.map((node) => !!node.inert);
    siblings.forEach((node) => {
      node.inert = true;
    });
    close.current?.focus();
    return () => {
      siblings.forEach((node, index) => {
        node.inert = inertStates[index];
      });
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  const columns = chartColumns(datasets, draft.view);
  const issues = chartIssues(draft, datasets);
  const seriesView = isSeriesView(draft.view);
  const update = (id: number, values: Partial<ChartConfig["series"][number]>) =>
    setDraft((current) => ({
      ...current,
      series: current.series.map((series) =>
        series.id === id ? { ...series, ...values } : series,
      ),
    }));
  const axisOptions = columns.map((column) => (
    <option key={column} value={column}>
      {column}
    </option>
  ));
  return createPortal(
    <div
      className="eda-chart-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        if (event.key !== "Tab") return;
        const controls = Array.from(
          panel.current?.querySelectorAll<HTMLElement>(
            "button:not(:disabled),select:not(:disabled),input:not(:disabled),[tabindex='0']",
          ) ?? [],
        );
        const first = controls[0],
          last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      <div
        ref={panel}
        className="eda-chart-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={helpId}
      >
        <header>
          <div>
            <h2 id={titleId}>Configure chart</h2>
            <p id={helpId}>
              Build series and compare columns ·{" "}
              {coverage === "full" ? "All rows" : "Sample"} · current plot input
            </p>
          </div>
          <button
            ref={close}
            className="button secondary small"
            aria-label="Close chart configuration"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        <div className="eda-chart-dialog-body">
          <div className="eda-chart-options">
            <label>
              Chart type
              <select
                aria-label="Chart type"
                value={draft.view}
                onChange={(event) => {
                  const view = event.target.value,
                    compatible = chartColumns(datasets, view);
                  setDraft((current) => ({
                    ...current,
                    view,
                    aggregation: ["Line plot", "Bar chart"].includes(view)
                      ? current.aggregation
                      : "none",
                    columns: current.columns.filter((column) =>
                      compatible.includes(column),
                    ),
                    series: current.series.every(
                      (series) =>
                        compatible.includes(series.x) &&
                        compatible.includes(series.y),
                    )
                      ? current.series
                      : initialChartConfig(datasets, view).series,
                  }));
                }}
              >
                {views.map((view) => (
                  <option key={view} value={view}>
                    {view === "Sample sequence" ? "Row sequence" : view}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Comparison
              <select
                aria-label="Chart comparison"
                value={draft.layout}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    layout:
                      event.target.value === "panels" ? "panels" : "overlay",
                  }))
                }
              >
                <option value="overlay">Overlay · shared axes</option>
                <option value="panels">Panels · up to four at once</option>
              </select>
            </label>
            {["Line plot", "Bar chart"].includes(draft.view) && (
              <label>
                Aggregate Y by X
                <select
                  aria-label="Chart aggregation"
                  value={draft.aggregation}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      aggregation: event.target.value as ChartAggregation,
                    }))
                  }
                >
                  <option value="none">None · individual observations</option>
                  <option value="sum">Sum</option>
                  <option value="mean">Mean</option>
                  <option value="min">Minimum</option>
                  <option value="max">Maximum</option>
                  <option value="count">Count of finite observations</option>
                </select>
              </label>
            )}
          </div>
          {seriesView ? (
            <>
              <div className="eda-chart-section-heading">
                <h3>Series</h3>
                <label className="eda-chart-checkbox">
                  <input
                    type="checkbox"
                    checked={draft.sharedX}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        sharedX: event.target.checked,
                        series: event.target.checked
                          ? current.series.map((series) => ({
                              ...series,
                              x: current.series[0]?.x ?? series.x,
                            }))
                          : current.series,
                      }))
                    }
                  />
                  Shared X
                </label>
              </div>
              {draft.sharedX && (
                <label className="eda-chart-shared-x">
                  X column
                  <select
                    aria-label="Shared X column"
                    value={draft.series[0]?.x ?? ""}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        series: current.series.map((series) => ({
                          ...series,
                          x: event.target.value,
                        })),
                      }))
                    }
                  >
                    {axisOptions}
                  </select>
                </label>
              )}
              <div className="eda-chart-series-list">
                {draft.series.map((series, index) => (
                  <fieldset key={series.id} className="eda-chart-series">
                    <legend>Series {index + 1}</legend>
                    <label className="eda-chart-checkbox">
                      <input
                        aria-label={`Show series ${index + 1}`}
                        type="checkbox"
                        checked={series.visible}
                        onChange={(event) =>
                          update(series.id, { visible: event.target.checked })
                        }
                      />
                      Show
                    </label>
                    <label>
                      Name
                      <input
                        aria-label={`Series ${index + 1} name`}
                        maxLength={100}
                        value={series.label}
                        onChange={(event) =>
                          update(series.id, { label: event.target.value })
                        }
                      />
                    </label>
                    {!draft.sharedX && (
                      <label>
                        X
                        <select
                          aria-label={`Series ${index + 1} X`}
                          value={series.x}
                          onChange={(event) =>
                            update(series.id, { x: event.target.value })
                          }
                        >
                          {axisOptions}
                        </select>
                      </label>
                    )}
                    <label>
                      Y
                      <select
                        aria-label={`Series ${index + 1} Y`}
                        value={series.y}
                        onChange={(event) =>
                          update(series.id, {
                            y: event.target.value,
                            ...(series.label === series.y
                              ? { label: event.target.value }
                              : {}),
                          })
                        }
                      >
                        {axisOptions}
                      </select>
                    </label>
                    {draft.view === "Bubble plot" && (
                      <label>
                        Size
                        <select
                          aria-label={`Series ${index + 1} size`}
                          value={series.size ?? ""}
                          onChange={(event) =>
                            update(series.id, { size: event.target.value })
                          }
                        >
                          <option value="">Choose column</option>
                          {axisOptions}
                        </select>
                      </label>
                    )}
                    <button
                      className="button secondary small"
                      aria-label={`Remove series ${index + 1}`}
                      disabled={draft.series.length === 1}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          series: current.series.filter(
                            (item) => item.id !== series.id,
                          ),
                        }))
                      }
                    >
                      <Trash2 size={14} />
                    </button>
                  </fieldset>
                ))}
              </div>
              <button
                className="button secondary small"
                disabled={draft.series.length >= 12 || !columns.length}
                onClick={() =>
                  setDraft((current) => {
                    const id =
                      Math.max(
                        0,
                        ...current.series.map((series) => series.id),
                      ) + 1;
                    const y =
                      columns.find(
                        (column) =>
                          !current.series.some(
                            (series) => series.y === column,
                          ) && column !== current.series[0]?.x,
                      ) ?? columns[0];
                    return {
                      ...current,
                      series: [
                        ...current.series,
                        {
                          id,
                          label: y,
                          x: current.series[0]?.x ?? columns[0],
                          y,
                          size:
                            columns.find(
                              (column) =>
                                column !== y && column !== current.series[0]?.x,
                            ) ?? null,
                          visible: true,
                        },
                      ],
                    };
                  })
                }
              >
                <Plus size={14} />
                Add series
              </button>
              <p className="eda-chart-help">
                Up to 12 series. Colors identify each dataset/series. Line
                charts connect observations in ascending X order; aggregation
                combines equal X values.
              </p>
            </>
          ) : (
            <>
              <div className="eda-chart-section-heading">
                <h3>Columns · {draft.columns.length} selected</h3>
                <button
                  className="button secondary small"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      columns: columns.filter((column) =>
                        column.toLowerCase().includes(search.toLowerCase()),
                      ),
                    }))
                  }
                >
                  Select matching
                </button>
              </div>
              <input
                className="eda-chart-search"
                aria-label="Search chart columns"
                placeholder="Search columns…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className="eda-chart-column-list">
                {columns
                  .filter((column) =>
                    column.toLowerCase().includes(search.toLowerCase()),
                  )
                  .map((column) => (
                    <label key={column} className="eda-chart-checkbox">
                      <input
                        type="checkbox"
                        checked={draft.columns.includes(column)}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            columns: event.target.checked
                              ? [...current.columns, column]
                              : current.columns.filter(
                                  (name) => name !== column,
                                ),
                          }))
                        }
                      />
                      <span title={column}>{column}</span>
                    </label>
                  ))}
              </div>
              <p className="eda-chart-help">
                Selected columns retain this order. Pairplot and coordinate
                views show four features at a time. Large comparisons remain
                navigable inside the card.
              </p>
            </>
          )}
          <div
            className="eda-chart-draft-summary"
            aria-label="Chart configuration summary"
          >
            {chartSummary(draft)}
          </div>
          {issues.length > 0 && (
            <p role="alert" className="eda-chart-error">
              {issues.join(" ")}
            </p>
          )}
        </div>
        <footer>
          <button className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            className="button primary"
            disabled={issues.length > 0}
            onClick={() => {
              onApply(structuredClone(draft));
              onClose();
            }}
          >
            Apply chart
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
