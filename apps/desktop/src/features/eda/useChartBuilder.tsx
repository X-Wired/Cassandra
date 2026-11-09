import { useState } from "react";
import { Settings2 } from "lucide-react";
import type { CatalogDataset, PlotCoverage } from "../../shared/native/types";
import { ChartBuilderDialog } from "./ChartBuilderDialog";
import { ConfiguredChart, type ChartContext } from "./ConfiguredChart";
import { initialChartConfig, type ChartConfig } from "./chartConfig";

export function useChartBuilder({
  datasets,
  coverage,
  context,
  view,
  x,
  y,
  views,
  loading,
  loadingMessage,
  label,
}: {
  datasets: CatalogDataset[];
  coverage: PlotCoverage;
  context?: ChartContext;
  view: string;
  x: string;
  y?: string;
  views: string[];
  loading: boolean;
  loadingMessage: string;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<ChartConfig | null>(null);
  return {
    active: config !== null,
    view: config?.view ?? view,
    actions: (
      <button
        className="button secondary small eda-configure-button"
        aria-label={`Configure ${label} chart`}
        disabled={loading || !datasets.length}
        onClick={() => setOpen(true)}
      >
        <Settings2 size={13} />
        <span>Configure chart</span>
      </button>
    ),
    content: config ? (
      <ConfiguredChart
        key={JSON.stringify(config)}
        config={config}
        datasets={datasets}
        coverage={coverage}
        context={context}
        loading={loading}
        loadingMessage={loadingMessage}
        onReset={() => setConfig(null)}
      />
    ) : null,
    dialog: open ? (
      <ChartBuilderDialog
        initial={config ?? initialChartConfig(datasets, view, x, y)}
        datasets={datasets}
        views={views}
        coverage={coverage}
        onApply={setConfig}
        onClose={() => setOpen(false)}
      />
    ) : null,
  };
}
