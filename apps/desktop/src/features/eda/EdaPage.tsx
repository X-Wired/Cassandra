import { useId, useRef, useState } from "react";
import { BarChart3, FolderOpen, RefreshCw, Square } from "lucide-react";
import type {
  CatalogEntry,
  DataPreview,
  DatasetProfile,
  JobUpdate,
  PlotCoverage,
} from "../../shared/native/types";
import { EmptyState } from "../../shared/ui/DataViews";
import {
  DatasetCard,
  ColumnProfileCard,
  QualityCard,
  PreviewCard,
} from "./EdaAnalysisCards";
import { DistributionCard, RelationshipsCard } from "./EdaPlotCards";
import {
  ALL_DATASETS,
  asPlotDataset,
  type CatalogExplorationState,
  type PlotDensityState,
  type PlotScatterState,
} from "./exploration";
import { PageItems, WorkflowTable } from "../../shared/ui/WorkflowPaging";
import "./eda.css";

type Section = "Overview" | "Explore";
const sections: Section[] = ["Overview", "Explore"];

export function EdaPage({
  profile,
  preview,
  busy,
  sources,
  activeSourceId,
  sourceStates,
  onSelectSource,
  catalogState,
  onCompareAll,
  coverage,
  onCoverage,
  density,
  onDensity,
  scatter,
  onScatter,
  onOpen,
  onPage,
  onError,
  jobs,
  onCancel,
}: {
  profile: DatasetProfile | null;
  preview: DataPreview | null;
  busy: boolean;
  sources: CatalogEntry[];
  activeSourceId: string;
  sourceStates: Record<string, string>;
  onSelectSource: (id: string) => void;
  catalogState: CatalogExplorationState;
  onCompareAll: () => void;
  coverage: PlotCoverage;
  onCoverage: (coverage: PlotCoverage) => void;
  density: PlotDensityState;
  onDensity: (x: string, y: string) => void;
  scatter: PlotScatterState;
  onScatter: (x: string, y: string, sourceIds: string[]) => void;
  onOpen: () => Promise<void>;
  onPage: (offset: number) => void;
  onError: (error: unknown) => void;
  jobs: JobUpdate[];
  onCancel: (id: string) => void;
}) {
  const [section, setSection] = useState<Section>("Overview");
  const id = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const activeJob = jobs.find(
    (job) => job.status === "running" || job.status === "queued",
  );
  const all = activeSourceId === ALL_DATASETS;
  const aggregate = all || coverage === "full";
  const comparison =
    aggregate && catalogState.status === "ready" ? catalogState.report : null;
  const profileSource =
    sources.find((source) => source.id === activeSourceId) ??
    sources.find((source) => source.path === profile?.path);
  const datasets = aggregate
    ? (comparison?.datasets ?? [])
    : profile
      ? [
          asPlotDataset(
            profile,
            profileSource?.alias ??
              profile.path.split(/[\\/]/).pop() ??
              "Dataset",
            profileSource?.id,
          ),
        ]
      : [];
  const canShow = aggregate ? comparison !== null : profile !== null;
  return (
    <div className="eda-workspace">
      <div className="eda-toolbar">
        <div className="eda-source">
          <span className="eyebrow">EXPLORATORY DATA ANALYSIS</span>
          {sources.length ? (
            <select
              aria-label="Active EDA dataset"
              value={activeSourceId}
              onChange={(event) => {
                onSelectSource(event.target.value);
                if (event.target.value === ALL_DATASETS) setSection("Explore");
              }}
            >
              {!activeSourceId && <option value="">Choose dataset</option>}
              <option value={ALL_DATASETS}>All · compare all datasets</option>
              {sources.map((source) => (
                <option
                  key={source.id}
                  value={source.id}
                  disabled={
                    sourceStates[source.id] === "changed" ||
                    sourceStates[source.id] === "missing"
                  }
                >
                  {source.alias}
                  {sourceStates[source.id] === "changed" ||
                  sourceStates[source.id] === "missing"
                    ? ` (${sourceStates[source.id]})`
                    : ""}
                </option>
              ))}
            </select>
          ) : (
            <strong title={profile?.path}>
              {profile?.path.split(/[\\/]/).pop() ?? "No dataset selected"}
            </strong>
          )}
        </div>
        <div className="eda-toolbar-actions">
          <label className="eda-select eda-coverage">
            <span>Plot data</span>
            <select
              aria-label="Plot data scope"
              value={coverage}
              onChange={(event) =>
                onCoverage(event.target.value === "full" ? "full" : "sample")
              }
            >
              <option value="sample">Sample</option>
              <option value="full">Full · all rows</option>
            </select>
          </label>
          {aggregate && (
            <button
              className="button secondary small"
              onClick={onCompareAll}
              disabled={catalogState.status === "loading"}
            >
              <RefreshCw size={13} />
              {catalogState.status === "loading"
                ? "Computing…"
                : all
                  ? "Refresh all"
                  : "Refresh full"}
            </button>
          )}
          {activeJob && (
            <div
              className="eda-job-indicator"
              role="status"
              title={activeJob.message ?? activeJob.stage}
            >
              <span className="status-dot" />{" "}
              <span>{activeJob.stage || activeJob.status}</span>
              <button
                aria-label="Cancel active job"
                onClick={() => onCancel(activeJob.jobId)}
              >
                <Square size={11} /> Cancel
              </button>
            </div>
          )}
          <button
            className="button secondary small"
            onClick={() => void onOpen().catch(onError)}
          >
            <FolderOpen size={14} /> Open data
          </button>
        </div>
      </div>
      <div
        className="eda-section-tabs"
        role="tablist"
        aria-label="EDA sections"
      >
        {sections.map((tab, index) => (
          <button
            key={tab}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            id={`${id}-${tab}`}
            role="tab"
            aria-selected={section === tab}
            aria-controls={`${id}-panel`}
            tabIndex={section === tab ? 0 : -1}
            className={section === tab ? "active" : ""}
            onClick={() => setSection(tab)}
            onKeyDown={(event) => {
              let next: number;
              if (event.key === "ArrowRight" || event.key === "ArrowLeft")
                next = (index + 1) % sections.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = sections.length - 1;
              else return;
              event.preventDefault();
              setSection(sections[next]);
              tabRefs.current[next]?.focus();
            }}
          >
            {tab}
            <span>
              {tab === "Overview"
                ? "Dataset, statistics & quality"
                : "Distributions & relationships"}
            </span>
          </button>
        ))}
      </div>
      {comparison && comparison.failures.length > 0 && (
        <div className="eda-catalog-warnings" role="status">
          <PageItems
            items={comparison.failures}
            label="Unavailable datasets"
            render={(failure) => (
              <p key={failure.source_id} title={failure.message}>
                {failure.alias} · {failure.message}
              </p>
            )}
          />
        </div>
      )}
      {canShow ? (
        <div
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-${section}`}
          className={
            section === "Explore"
              ? "eda-dashboard eda-explore-dashboard"
              : aggregate
                ? "eda-catalog-overview"
                : "eda-dashboard"
          }
        >
          {section === "Overview" && aggregate ? (
            <>
              <h2>{all ? "All datasets" : "Full-data profile"}</h2>
              <p>
                {coverage === "full"
                  ? "Charts use all source rows. Point inspection is available in Sample mode; Full mode offers exact density grids."
                  : "Exact totals and bounded sample coverage. Datasets stay separate."}
              </p>
              <WorkflowTable
                label="All datasets"
                headings={[
                  "Dataset",
                  "Rows · exact",
                  "Columns",
                  "Plot rows",
                  "Missing cells · exact",
                ]}
                rows={datasets.map((dataset) => [
                  dataset.alias,
                  dataset.row_count.toLocaleString(),
                  dataset.column_count,
                  (coverage === "full"
                    ? dataset.row_count
                    : dataset.sampling.sampled_rows
                  ).toLocaleString(),
                  dataset.exact_columns
                    .reduce((total, column) => total + column.null_count, 0)
                    .toLocaleString(),
                ])}
              />
            </>
          ) : section === "Overview" && profile ? (
            <>
              <DatasetCard profile={profile} />
              <ColumnProfileCard
                key={`columns-${profile.dataset_id}`}
                profile={profile}
              />
              <QualityCard
                key={`quality-${profile.dataset_id}`}
                profile={profile}
              />
              <PreviewCard
                key={`preview-${profile.dataset_id}`}
                preview={preview ?? profile.preview}
                onPage={onPage}
              />
            </>
          ) : (
            <>
              <DistributionCard
                key={`distribution-${all ? "all" : coverage === "full" ? datasets[0]?.source_id : profile?.dataset_id}-${coverage}`}
                datasets={datasets}
                coverage={coverage}
                scatter={scatter}
                onScatter={onScatter}
              />
              <RelationshipsCard
                key={`relationships-${all ? "all" : coverage === "full" ? datasets[0]?.source_id : profile?.dataset_id}-${coverage}`}
                datasets={datasets}
                coverage={coverage}
                density={density}
                onDensity={onDensity}
              />
            </>
          )}
        </div>
      ) : (
        <div
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-${section}`}
          className="eda-empty-workspace"
        >
          <EmptyState
            icon={BarChart3}
            title={
              aggregate
                ? catalogState.status === "loading"
                  ? coverage === "full"
                    ? "Computing full-data plots…"
                    : "Comparing all datasets…"
                  : "Prepare dataset plots"
                : busy
                  ? "Opening dataset…"
                  : "Open a dataset to begin"
            }
            text={
              aggregate
                ? catalogState.status === "error"
                  ? catalogState.message
                  : coverage === "full"
                    ? "Reading all rows with bounded histogram, correlation and external-sort aggregation. Track or cancel this job in Record."
                    : "Profile catalog sources sequentially and compare their bounded samples on shared axes."
                : "Choose a local file to see its profile, preview rows, and plots."
            }
            action={
              aggregate
                ? coverage === "full"
                  ? "Compute full-data plots"
                  : "Compare all datasets"
                : "Open dataset"
            }
            onClick={() => {
              if (aggregate) {
                if (catalogState.status !== "loading") onCompareAll();
              } else void onOpen().catch(onError);
            }}
          />
        </div>
      )}
      {canShow && (
        <div
          className="eda-provenance"
          title="Charts, duplicates, quantiles and category cardinality describe the bounded sample. Exact aggregates cover the complete dataset. The byte limit can affect sampling of very wide rows."
        >
          <span>
            {aggregate
              ? `${datasets.length} datasets · ${coverage === "full" ? "all source rows" : "bounded samples"} · no row joins`
              : `Exact totals: ${profile!.row_count.toLocaleString()} rows · ${profile!.column_count} columns`}
          </span>
          <span>
            {coverage === "full"
              ? "Full histograms, exact quantiles and correlations · bounded density display"
              : all
                ? "Per dataset: up to 50,000 rows / 64 MiB · seed 42"
                : `Sample: ${profile!.sampling.sampled_rows.toLocaleString()} rows · seed ${profile!.sampling.seed}`}
          </span>
        </div>
      )}
    </div>
  );
}
