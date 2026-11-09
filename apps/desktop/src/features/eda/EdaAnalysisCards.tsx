import { useRef, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import type {
  DatasetProfile,
  DatasetSelection,
  SelectionDestination,
} from "../../shared/native/types";
import { EdaDataTable } from "./EdaDataTable";
import {
  EdaCard,
  EdaEmpty,
  EdaMetric,
  EdaPager,
  EdaSelect,
  fmt,
  useTableCapacity,
} from "./EdaCard";
import { MissingnessMap } from "./EdaCharts";

const isNumeric = (type: string) => /^(U?Int\d+|Float\d+)$/.test(type);

export function DatasetCard({ profile }: { profile: DatasetProfile }) {
  const missing = profile.exact_columns.reduce(
    (total, column) => total + column.null_count,
    0,
  );
  const cells = profile.row_count * profile.column_count;
  return (
    <EdaCard
      title="Dataset"
      subtitle="Complete dataset totals and sample coverage"
      badge="EXACT TOTALS"
    >
      <div className="eda-snapshot">
        <EdaMetric
          label="Rows"
          value={profile.row_count.toLocaleString()}
          detail="Complete dataset"
        />
        <EdaMetric
          label="Columns"
          value={profile.column_count.toLocaleString()}
          detail={`${profile.exact_columns.filter((column) => isNumeric(column.data_type)).length} numeric`}
        />
        <EdaMetric
          label="Missing cells"
          value={missing.toLocaleString()}
          detail={`${(cells ? (missing * 100) / cells : 0).toFixed(2)}% of all cells`}
        />
        <EdaMetric
          label="Duplicate rows · sample"
          value={profile.sample_profile.duplicate_rows.toLocaleString()}
          detail={`Within ${profile.sampling.sampled_rows.toLocaleString()} sampled rows`}
        />
      </div>
      <p className="eda-footnote" title={profile.path}>
        {profile.path}
      </p>
    </EdaCard>
  );
}

export function ColumnProfileCard({ profile }: { profile: DatasetProfile }) {
  const [view, setView] = useState("Exact aggregates");
  const [columnName, setColumnName] = useState(
    profile.exact_columns[0]?.name ?? "",
  );
  const [frequencyOffset, setFrequencyOffset] = useState(0);
  const exact = profile.exact_columns.find(
    (column) => column.name === columnName,
  );
  const sample = profile.sample_profile.columns.find(
    (column) => column.name === columnName,
  );
  const metrics: [string, number | null | undefined][] =
    view === "Exact aggregates"
      ? [
          ["Mean", exact?.mean],
          ["Std deviation", exact?.std],
          ["Min", exact?.min],
          ["Max", exact?.max],
          ["Non-null", exact?.non_null_count],
          ["Null", exact?.null_count],
        ]
      : [
          ["Finite count", sample?.count],
          ["25%", sample?.q25],
          ["Median", sample?.median],
          ["75%", sample?.q75],
          ["Skewness", sample?.skewness],
          ["Kurtosis", sample?.kurtosis],
        ];
  return (
    <EdaCard
      title="Column profile"
      subtitle={
        view === "Exact aggregates"
          ? "Aggregates over every row"
          : "Statistics from the bounded sample"
      }
      badge={view === "Exact aggregates" ? "EXACT" : "SAMPLED"}
    >
      <div className="eda-controls">
        <EdaSelect
          label="Profile column"
          value={columnName}
          onChange={(name) => {
            setColumnName(name);
            setFrequencyOffset(0);
          }}
        >
          {profile.exact_columns.map((column) => (
            <option key={column.name}>{column.name}</option>
          ))}
        </EdaSelect>
        <EdaSelect
          label="Profile view"
          value={view}
          onChange={(value) => {
            setView(value);
            setFrequencyOffset(0);
          }}
        >
          {["Exact aggregates", "Sample statistics", "Sample categories"].map(
            (value) => (
              <option key={value}>{value}</option>
            ),
          )}
        </EdaSelect>
      </div>
      {!exact ? (
        <EdaEmpty text="No columns to profile." />
      ) : view === "Sample categories" ? (
        sample?.value_counts.length ? (
          <>
            <div className="eda-frequency-list">
              {sample.value_counts
                .slice(frequencyOffset, frequencyOffset + 3)
                .map((item) => (
                  <div className="eda-frequency" key={item.value}>
                    <span title={item.value}>
                      {item.value || "(empty string)"}
                    </span>
                    <div>
                      <i
                        style={{
                          width: `${sample.count ? (item.count / sample.count) * 100 : 0}%`,
                        }}
                      />
                    </div>
                    <b>{item.count.toLocaleString()}</b>
                  </div>
                ))}
            </div>
            <EdaPager
              label="Categories"
              offset={frequencyOffset}
              size={3}
              total={sample.value_counts.length}
              onPage={setFrequencyOffset}
            />
            <p className="eda-footnote">
              {sample.unique_count?.toLocaleString() ?? "N/A"} unique values in
              the sample
            </p>
          </>
        ) : (
          <EdaEmpty text="No category frequencies for this column." />
        )
      ) : (
        <>
          <div className="eda-stat-grid">
            {metrics.map(([label, value]) => (
              <EdaMetric
                key={label}
                label={label}
                value={
                  label === "Non-null" ||
                  label === "Null" ||
                  label === "Finite count"
                    ? (value?.toLocaleString() ?? "N/A")
                    : fmt(value)
                }
              />
            ))}
          </div>
          <p className="eda-footnote">
            {exact.data_type} ·{" "}
            {view === "Exact aggregates"
              ? `${exact.non_finite_count.toLocaleString()} non-finite values excluded`
              : `${profile.sampling.sampled_rows.toLocaleString()} sampled rows · seed ${profile.sampling.seed}`}
          </p>
        </>
      )}
    </EdaCard>
  );
}

export function QualityCard({ profile }: { profile: DatasetProfile }) {
  const [view, setView] = useState("Exact counts");
  const [offset, setOffset] = useState(0);
  const [mapColumn, setMapColumn] = useState(0);
  const [mapRow, setMapRow] = useState(0);
  const { ref, capacity } = useTableCapacity(view);
  const missingness = profile.sample_profile.missingness;
  const columns = profile.exact_columns;
  const start = Math.min(offset, Math.max(0, columns.length - 1));
  return (
    <EdaCard
      title="Data quality"
      subtitle="Nulls and non-finite values stay distinct"
      badge={view === "Exact counts" ? "EXACT" : "SAMPLED MAP"}
    >
      <div className="eda-controls">
        <EdaSelect label="Quality view" value={view} onChange={setView}>
          <option>Exact counts</option>
          <option>Sample missingness</option>
        </EdaSelect>
        {view !== "Exact counts" && (
          <EdaSelect
            label="Missingness columns"
            value={String(mapColumn)}
            onChange={(value) => setMapColumn(Number(value))}
          >
            {Array.from(
              { length: Math.ceil(missingness.columns.length / 16) },
              (_, index) => (
                <option key={index} value={index * 16}>
                  Columns {index * 16 + 1}–
                  {Math.min((index + 1) * 16, missingness.columns.length)}
                </option>
              ),
            )}
          </EdaSelect>
        )}
      </div>
      {view === "Exact counts" ? (
        <>
          <div className="eda-bounded-table" ref={ref}>
            <table>
              <thead>
                <tr>
                  <th>Column</th>
                  <th>Nulls</th>
                  <th>Null %</th>
                  <th>Non-finite</th>
                </tr>
              </thead>
              <tbody>
                {columns.slice(start, start + capacity).map((column) => (
                  <tr key={column.name}>
                    <th title={column.name}>{column.name}</th>
                    <td>{column.null_count.toLocaleString()}</td>
                    <td>
                      {(profile.row_count
                        ? (column.null_count * 100) / profile.row_count
                        : 0
                      ).toFixed(1)}
                      %
                    </td>
                    <td>{column.non_finite_count.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!columns.length && <EdaEmpty text="No columns to inspect." />}
          </div>
          <EdaPager
            label="Fields"
            offset={start}
            size={capacity}
            total={columns.length}
            onPage={setOffset}
          />
        </>
      ) : missingness.sampled_rows.length ? (
        <>
          <div className="eda-missingness">
            <MissingnessMap
              profile={{
                ...missingness,
                columns: missingness.columns.slice(mapColumn, mapColumn + 16),
                sampled_rows: missingness.sampled_rows
                  .slice(mapRow, mapRow + 16)
                  .map((row) => row.slice(mapColumn, mapColumn + 16)),
              }}
              totalColumns={profile.column_count}
              rowOffset={mapRow}
            />
          </div>
          <EdaPager
            label="Map rows"
            offset={mapRow}
            size={16}
            total={missingness.sampled_rows.length}
            onPage={setMapRow}
          />
        </>
      ) : (
        <EdaEmpty text="This sample has no rows to display." />
      )}
    </EdaCard>
  );
}

export function PreviewCard({
  profile,
  busy,
  onAdd,
  onError,
  initialSelection,
  onSelectionChange,
}: {
  profile: DatasetProfile;
  busy: boolean;
  onAdd: (
    destination: SelectionDestination,
    selection: DatasetSelection,
  ) => Promise<void>;
  onError: (error: unknown) => void;
  initialSelection?: DatasetSelection | null;
  onSelectionChange?: (selection: DatasetSelection | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <EdaCard
      title="Data preview"
      subtitle="Select a range to reuse as a source or sample"
      badge={`${profile.row_count.toLocaleString()} ROWS`}
      className={`eda-preview-card${expanded ? " eda-preview-card-expanded" : ""}`}
      actions={
        <button
          ref={toggle}
          className="eda-preview-expand"
          aria-label={expanded ? "Restore data preview" : "Expand data preview"}
          aria-pressed={expanded}
          title={expanded ? "Restore cards (Esc)" : "Expand data preview"}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      }
      onKeyDown={(event) => {
        if (event.key === "Escape" && expanded) {
          event.preventDefault();
          setExpanded(false);
          toggle.current?.focus();
        }
      }}
    >
      <EdaDataTable
        key={profile.dataset_id}
        profile={profile}
        busy={busy}
        expanded={expanded}
        onAdd={onAdd}
        onError={onError}
        initialSelection={initialSelection}
        onSelectionChange={onSelectionChange}
      />
    </EdaCard>
  );
}
