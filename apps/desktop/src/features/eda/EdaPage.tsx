import { useId, useRef, useState } from "react";
import { BarChart3, FolderOpen, RefreshCw, Square } from "lucide-react";
import type {
  CatalogEntry,
  DatasetSelection,
  SelectionDestination,
  DatasetProfile,
  JobUpdate,
  PlotCoverage,
  PlotInput,
  RelationshipKind,
} from "../../shared/native/types";
import { EmptyState } from "../../shared/ui/DataViews";
import {
  DatasetCard,
  ColumnProfileCard,
  QualityCard,
  PreviewCard,
} from "./EdaAnalysisCards";
import { DistributionCard, RelationshipsCard } from "./EdaPlotCards";
import type { ChartContext } from "./ConfiguredChart";
import {
  ALL_DATASETS,
  asPlotDataset,
  type CatalogExplorationState,
  type PlotDensityState,
  type PlotScatterState,
  type PlotRelationshipState,
} from "./exploration";
import { PageItems, WorkflowTable } from "../../shared/ui/WorkflowPaging";
import "./eda.css";

type Section = "Overview" | "Explore" | "Entity relationships";
export type EdaNavigation = { section: "Overview" | "Entity relationships" };

export function EdaPage({
  profile,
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
  onError,
  jobs,
  onCancel,
  onAddSelection,
  selectionBusy = false,
  currentSelection = null,
  onSelectionChange,
  plotInput = "dataset",
  onPlotInput,
  plotProfile,
  plotSource,
  plotsLoading = false,
  plotStatus,
  relationship,
  onRelationship,
  chartContext,
  schemaPanel,
  navigation,
}: {
  profile: DatasetProfile | null;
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
  onError: (error: unknown) => void;
  jobs: JobUpdate[];
  onCancel: (id: string) => void;
  onAddSelection: (
    destination: SelectionDestination,
    selection: DatasetSelection,
  ) => Promise<void>;
  selectionBusy?: boolean;
  currentSelection?: DatasetSelection | null;
  onSelectionChange?: (selection: DatasetSelection | null) => void;
  plotInput?: PlotInput;
  onPlotInput?: (input: PlotInput) => void;
  plotProfile?: DatasetProfile | null;
  plotSource?: CatalogEntry;
  plotsLoading?: boolean;
  plotStatus?: string;
  relationship?: PlotRelationshipState;
  chartContext?: ChartContext;
  schemaPanel?: React.ReactNode;
  navigation?: EdaNavigation;
  onRelationship?: (
    kind: RelationshipKind,
    features: string[],
    sourceIds: string[],
  ) => void;
}) {
  const [view, setView] = useState<{
    section: Section;
    navigation?: EdaNavigation;
  }>({
    section: navigation?.section ?? "Overview",
    navigation,
  });
  const sections: Section[] = schemaPanel
    ? ["Overview", "Explore", "Entity relationships"]
    : ["Overview", "Explore"];
  const section =
    navigation && navigation !== view.navigation
      ? navigation.section
      : view.section;
  const setSection = (section: Section) => setView({ section, navigation });
  const showSchema = section === "Entity relationships";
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
  const chartProfile = plotProfile === undefined ? profile : plotProfile;
  const chartSource = plotSource ?? profileSource;
  const overviewProfile =
    !all && profile && (!profileSource || profileSource.path === profile.path)
      ? profile
      : null;
  const sampleDatasets = chartProfile
    ? [
        asPlotDataset(
          chartProfile,
          chartSource?.alias ??
            chartProfile.path.split(/[\\/]/).pop() ??
            "Dataset",
          chartSource?.id,
        ),
      ]
    : [];
  const datasets = aggregate
    ? (comparison?.datasets ?? sampleDatasets)
    : sampleDatasets;
  const canShow =
    section === "Explore"
      ? sources.length > 0 ||
        chartProfile !== null ||
        comparison !== null ||
        plotsLoading
      : overviewProfile !== null || comparison !== null;
  const overviewAggregate = aggregate && !overviewProfile;
  const pendingPlots = plotsLoading || (aggregate && !comparison);
  const displayedProfile =
    section === "Overview" ? overviewProfile : chartProfile;
  const pendingMessage =
    plotStatus ??
    (catalogState.status === "error"
      ? catalogState.message
      : "Preparing plot data…");
  return (
    <div className="eda-workspace">
      <div className="eda-toolbar" hidden={showSchema}>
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
          <label className="eda-select eda-plot-input">
            <span>Plot input</span>
            <select
              aria-label="Plot input"
              value={plotInput}
              onChange={(event) =>
                onPlotInput?.(
                  event.target.value === "selection" ? "selection" : "dataset",
                )
              }
            >
              <option value="dataset">Dataset</option>
              <option value="selection" disabled={!currentSelection}>
                Current selection
              </option>
            </select>
          </label>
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
              <option value="full">All · every row</option>
            </select>
          </label>
          {(aggregate || plotInput === "selection") && (
            <button
              className="button secondary small"
              onClick={onCompareAll}
              disabled={
                catalogState.status === "loading" ||
                (plotInput === "selection" && (busy || !currentSelection))
              }
            >
              <RefreshCw size={13} />
              {catalogState.status === "loading"
                ? "Computing…"
                : plotInput === "selection"
                  ? "Refresh selection"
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
                : tab === "Explore"
                  ? "Distributions & relationships"
                  : "SQL tables & keys"}
            </span>
          </button>
        ))}
      </div>
      {!showSchema && comparison && comparison.failures.length > 0 && (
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
      {showSchema ? (
        <div
          className="eda-schema-panel"
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-${section}`}
        >
          {schemaPanel}
        </div>
      ) : canShow ? (
        <div
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-${section}`}
          className={
            section === "Explore"
              ? "eda-dashboard eda-explore-dashboard"
              : overviewAggregate
                ? "eda-catalog-overview"
                : "eda-dashboard"
          }
        >
          {section === "Overview" && overviewAggregate ? (
            <>
              <h2>{all ? "All datasets" : "Full-data profile"}</h2>
              <p>
                {coverage === "full"
                  ? "All source rows contribute to charts, including full point and line plots."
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
                profile={profile}
                busy={selectionBusy}
                onAdd={onAddSelection}
                onError={onError}
                initialSelection={currentSelection}
                onSelectionChange={onSelectionChange}
              />
            </>
          ) : (
            <>
              <DistributionCard
                chartContext={chartContext}
                key={`distribution-${activeSourceId || profile?.dataset_id}`}
                datasets={datasets}
                coverage={coverage}
                scatter={scatter}
                onScatter={onScatter}
                loading={pendingPlots}
                loadingMessage={pendingMessage}
              />
              <RelationshipsCard
                chartContext={chartContext}
                key={`relationships-${activeSourceId || profile?.dataset_id}`}
                datasets={datasets}
                coverage={coverage}
                density={density}
                onDensity={onDensity}
                relationship={relationship}
                onRelationship={onRelationship}
                loading={pendingPlots}
                loadingMessage={pendingMessage}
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
          title={
            coverage === "full"
              ? "All rows from the selected plot input contribute to charts. Points that overlap can share a pixel."
              : "Charts, duplicates, quantiles and category cardinality describe the bounded sample. Exact aggregates cover the selected input. The byte limit can affect sampling of very wide rows."
          }
        >
          <span>
            {aggregate
              ? `${datasets.length} datasets · ${coverage === "full" ? "all source rows" : "bounded samples"} · no row joins`
              : displayedProfile
                ? `Exact totals: ${displayedProfile.row_count.toLocaleString()} rows · ${displayedProfile.column_count} columns`
                : "Preparing plot input…"}
          </span>
          <span>
            {coverage === "full"
              ? "Full histograms, exact quantiles and correlations · bounded density display"
              : all
                ? "Per dataset: up to 50,000 rows / 64 MiB · seed 42"
                : displayedProfile
                  ? `Sample: ${displayedProfile.sampling.sampled_rows.toLocaleString()} rows · seed ${displayedProfile.sampling.seed}`
                  : "Choose a prepared dataset or selection"}
          </span>
        </div>
      )}
    </div>
  );
}
