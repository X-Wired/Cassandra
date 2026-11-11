import { useState, type ReactNode } from "react";
import {
  ArrowDownToLine,
  BarChart3,
  FileSliders,
  Layers3,
  Play,
} from "lucide-react";
import type { SourceReadOptions } from "../../shared/native/types";
import { ConvertCard } from "./ConvertCard";
import { ConvertFiles } from "./ConvertFiles";
import { ConvertFormats } from "./ConvertFormats";
import { ConvertReadOptions } from "./ConvertReadOptions";
import "./convert.css";

type Section = "files" | "read" | "formats" | "reports";

export function ConvertPage({
  readOptions,
  onReadOptions,
  reports,
  input,
  output,
  directory,
  setDirectory,
  target,
  setTarget,
  compression,
  setCompression,
  partitions,
  setPartitions,
  busy,
  onInput,
  onOutput,
  onRun,
  onRecord,
  catalogPicker,
}: {
  readOptions: SourceReadOptions;
  onReadOptions: (value: SourceReadOptions) => void;
  reports: ReactNode;
  input: string;
  output: string;
  directory: boolean;
  setDirectory: (value: boolean) => void;
  target: string;
  setTarget: (value: string) => void;
  compression: string;
  setCompression: (value: string) => void;
  partitions: string;
  setPartitions: (value: string) => void;
  busy: boolean;
  onInput: () => void;
  onOutput: () => void;
  onRun: () => void;
  onRecord: () => void;
  catalogPicker?: ReactNode;
}) {
  const [expanded, setExpanded] = useState<Section | null>(null);
  const cardState = (section: Section) => ({
    expanded: expanded === section,
    hidden: expanded !== null && expanded !== section,
    onToggle: () => setExpanded(expanded === section ? null : section),
  });
  const ready = !!input && !!output;
  return (
    <section className="convert-workspace" aria-label="Conversion workspace">
      <header className="convert-heading">
        <div>
          <h1>Prepare your next data format</h1>
          <p>Choose your files, adjust the settings, then convert locally.</p>
        </div>
        <span>Local files · Local outputs</span>
      </header>
      <div
        className={`convert-grid${expanded ? " convert-grid-expanded" : ""}`}
      >
        <ConvertCard
          title="Convert files"
          subtitle="01 · Choose your source and destination"
          icon={<ArrowDownToLine size={17} />}
          {...cardState("files")}
          footer={
            <>
              <div className="convert-run-summary" aria-live="polite">
                <span>
                  {busy
                    ? "Conversion in progress"
                    : ready
                      ? `Ready to write ${target.toUpperCase()}`
                      : "Choose an input and output to begin"}
                </span>
                <button className="convert-text-button" onClick={onRecord}>
                  View in Record
                </button>
              </div>
              <button
                className="button primary full"
                disabled={!ready || busy}
                onClick={onRun}
              >
                <Play size={14} /> {busy ? "Converting…" : "Start conversion"}
              </button>
            </>
          }
        >
          <ConvertFiles
            input={input}
            output={output}
            directory={directory}
            partitioned={target === "parquet" && !!partitions.trim()}
            onDirectory={setDirectory}
            onInput={onInput}
            onOutput={onOutput}
            disabled={busy}
            catalogPicker={catalogPicker}
          />
        </ConvertCard>
        <ConvertCard
          title="Read options"
          subtitle="02 · Define how source values are read"
          icon={<FileSliders size={17} />}
          {...cardState("read")}
        >
          <ConvertReadOptions
            value={readOptions}
            onChange={onReadOptions}
            disabled={busy}
          />
        </ConvertCard>
        <ConvertCard
          title="Formats"
          subtitle="03 · Choose how your data will be stored"
          icon={<Layers3 size={17} />}
          {...cardState("formats")}
        >
          <ConvertFormats
            target={target}
            onTarget={setTarget}
            compression={compression}
            onCompression={setCompression}
            partitions={partitions}
            onPartitions={setPartitions}
            disabled={busy}
          />
        </ConvertCard>
        <ConvertCard
          title="Reports & charts"
          subtitle="04 · Export insights from a catalog dataset"
          icon={<BarChart3 size={17} />}
          {...cardState("reports")}
        >
          {reports}
        </ConvertCard>
      </div>
    </section>
  );
}
