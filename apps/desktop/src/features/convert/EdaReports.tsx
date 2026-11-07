import { useState } from "react";
import { BarChart3, Check, FolderOpen, Play } from "lucide-react";
import { chooseDirectory } from "../../shared/native/commands";
import type { CatalogEntry } from "../../shared/native/types";

export function EdaReports({
  sources,
  activeId,
  sourceStates,
  reportChoice,
  setReportChoice,
  reportDirectory,
  setReportDirectory,
  plotDirectory,
  setPlotDirectory,
  busy,
  onRun,
  onError,
}: {
  sources: CatalogEntry[];
  activeId: string;
  sourceStates: Record<string, string>;
  reportChoice: string;
  setReportChoice: (value: string) => void;
  reportDirectory: string;
  setReportDirectory: (path: string) => void;
  plotDirectory: string;
  setPlotDirectory: (path: string) => void;
  busy: boolean;
  onRun: (id: string) => void;
  onError: (error: unknown) => void;
}) {
  const [selected, setSelected] = useState(activeId);
  const source =
    sources.find((entry) => entry.id === selected) ??
    sources.find((entry) => entry.id === activeId) ??
    sources[0];
  const unavailable =
    source &&
    (sourceStates[source.id] === "changed" ||
      sourceStates[source.id] === "missing");
  const choose = async (title: string, onChoose: (path: string) => void) => {
    try {
      const path = await chooseDirectory(title);
      if (path) onChoose(path);
    } catch (error) {
      onError(error);
    }
  };
  return (
    <div className="convert-reports">
      <div className="convert-reports-fields">
        <div className="form-grid">
          <label>
            Report dataset
            <select
              value={source?.id ?? ""}
              onChange={(event) => setSelected(event.target.value)}
            >
              {!sources.length && (
                <option value="">Add a dataset to the catalog</option>
              )}
              {sources.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.alias}
                  {sourceStates[entry.id] === "changed" ||
                  sourceStates[entry.id] === "missing"
                    ? ` (${sourceStates[entry.id]})`
                    : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            Report format
            <select
              value={reportChoice}
              onChange={(event) => setReportChoice(event.target.value)}
            >
              <option value="interactive">Interactive dashboard</option>
              <option value="static">Static summary</option>
            </select>
          </label>
        </div>
        <div className="convert-report-target">
          <button
            className="path-select"
            title={reportDirectory || "Choose report folder"}
            onClick={() =>
              void choose("Choose report output folder", setReportDirectory)
            }
          >
            <FolderOpen size={15} />
            <span>{reportDirectory || "Choose report folder"}</span>
          </button>
          {reportDirectory && (
            <button
              className="button secondary small"
              onClick={() => setReportDirectory("")}
            >
              Clear report folder
            </button>
          )}
        </div>
        <div className="convert-report-target">
          <button
            className="path-select"
            title={plotDirectory || "Optional: PNG chart folder"}
            onClick={() =>
              void choose("Choose plot output folder", setPlotDirectory)
            }
          >
            <BarChart3 size={15} />
            <span>{plotDirectory || "Optional: PNG chart folder"}</span>
          </button>
          {plotDirectory && (
            <button
              className="button secondary small"
              onClick={() => setPlotDirectory("")}
            >
              Clear chart folder
            </button>
          )}
        </div>
        {unavailable && (
          <p role="alert">
            Refresh or locate this source before generating a report.
          </p>
        )}
      </div>
      <div className="convert-reports-footer">
        <button
          className="button primary"
          disabled={
            busy ||
            !source ||
            !!unavailable ||
            (!reportDirectory && !plotDirectory)
          }
          onClick={() => {
            if (source) onRun(source.id);
          }}
        >
          <Play size={14} />
          {busy ? "Generating…" : "Generate EDA"}
        </button>
        <small>
          <Check size={12} /> Outputs stay on this device. Track generation in
          Record.
        </small>
      </div>
    </div>
  );
}
