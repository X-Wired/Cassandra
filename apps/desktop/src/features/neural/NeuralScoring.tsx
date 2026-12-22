import { useEffect, useRef, useState } from "react";
import { native, saveFile } from "../../shared/native/commands";
import { errorMessage } from "../../shared/native/decode";
import {
  neuralNative,
  neuralScoringResult,
  type NeuralReport,
  type NeuralScope,
  type NeuralScoring as ScoringResult,
} from "../../shared/native/neural";
import type {
  CatalogEntry,
  JobUpdate,
  SourceMetadata,
} from "../../shared/native/types";

type Inspection = {
  source: CatalogEntry;
  metadata: SourceMetadata | null;
  error: string;
};

type ScoringProps = {
  catalog: CatalogEntry[];
  report: NeuralReport | null;
  scope: NeuralScope;
  disabled: boolean;
  scoringAvailable: boolean | undefined;
  prepareSource: (source: CatalogEntry) => Promise<void>;
  runJob: (
    start: () => Promise<string>,
    accept: (job: JobUpdate) => void,
  ) => Promise<string>;
  onBusy: (busy: boolean) => void;
};

/** Apply the opened run to another catalog source and save the predictions. */
export function NeuralScoring({
  catalog,
  report,
  scope,
  disabled,
  scoringAvailable,
  prepareSource,
  runJob,
  onBusy,
}: ScoringProps) {
  const [sourceId, setSourceId] = useState("");
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [job, setJob] = useState<{ id: string | null; message: string } | null>(
    null,
  );
  const [result, setResult] = useState<ScoringResult | null>(null);
  const [error, setError] = useState("");
  const prepareRef = useRef(prepareSource);
  const mounted = useRef(true);
  prepareRef.current = prepareSource;
  const source = catalog.find((entry) => entry.id === sourceId);
  const current = inspection?.source === source ? inspection : null;
  const metadata = current?.metadata ?? null;
  const runId = report?.outcome ? report.summary.id : null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    setResult(null);
    setError("");
  }, [runId]);

  useEffect(() => {
    onBusy(job !== null);
  }, [job, onBusy]);

  useEffect(() => {
    if (!source) return;
    const abort = new AbortController();
    void (async () => {
      try {
        await prepareRef.current(source);
        if (abort.signal.aborted) return;
        const found = await native.inspectSource(
          source.path,
          source.read_options,
          abort.signal,
        );
        if (!abort.signal.aborted)
          setInspection({ source, metadata: found, error: "" });
      } catch (problem) {
        if (!abort.signal.aborted)
          setInspection({
            source,
            metadata: null,
            error: errorMessage(problem),
          });
      }
    })();
    return () => abort.abort();
  }, [source]);

  if (!report || !runId)
    return (
      <p className="neural-scoring-empty">
        Open a successful run from History to score another source with its
        model.
      </p>
    );

  const predictors = report.request.predictors;
  const missing = metadata
    ? predictors.filter(
        (name) => !metadata.columns.some(([column]) => column === name),
      )
    : [];
  const issue = !source
    ? "Choose a catalog source to score."
    : current?.error
      ? current.error
      : !metadata
        ? "Reading the source columns…"
        : missing.length
          ? `The source is missing ${missing.join(", ")}.`
          : scoringAvailable === false
            ? `Update the Cassandra package to score with ${report.request.engine}.`
            : "";

  async function handleScore() {
    if (!source || !metadata || issue || job || !runId) return;
    setError("");
    setResult(null);
    const output = await saveFile(
      "Save predictions",
      `${source.alias}-predictions.parquet`,
      ["parquet", "csv"],
    ).catch((problem: unknown) => {
      setError(errorMessage(problem));
      return null;
    });
    if (!output || !mounted.current) return;
    let jobId: string | null = null;
    setJob({ id: null, message: "Starting scoring" });
    try {
      await runJob(
        async () => {
          jobId = await neuralNative.score(
            scope,
            runId,
            { ...source, fingerprint: metadata.fingerprint },
            output,
          );
          if (mounted.current) setJob({ id: jobId, message: "Scoring rows" });
          return jobId;
        },
        (update) => {
          if (
            !mounted.current ||
            update.kind !== "neural_scoring" ||
            update.jobId !== jobId
          )
            return;
          setJob(null);
          const scored = neuralScoringResult(update.result);
          if (update.status === "succeeded" && scored) setResult(scored);
          else if (update.status === "cancelled")
            setError("Scoring was cancelled.");
          else
            setError(
              update.error?.message ?? update.message ?? "Scoring failed.",
            );
        },
      );
    } catch (problem) {
      if (jobId) void native.cancel(jobId).catch(() => undefined);
      if (!mounted.current) return;
      setJob(null);
      setError(errorMessage(problem));
    }
  }

  return (
    <div className="neural-settings neural-scoring">
      <p>
        Apply this run to another source. The output keeps every source column
        and adds the prediction
        {report.request.task === "classification" ? " and its probability" : ""}
        .
      </p>
      <label>
        Source to score
        <select
          value={sourceId}
          disabled={disabled || job !== null}
          onChange={(event) => {
            setSourceId(event.target.value);
            setResult(null);
            setError("");
          }}
        >
          <option value="">Choose a source</option>
          {catalog.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.alias}
            </option>
          ))}
        </select>
      </label>
      <p>Required columns: {predictors.join(", ")}</p>
      {issue && !job && <p>{issue}</p>}
      {job && <p role="status">{job.message}</p>}
      {error && (
        <p role="alert" className="neural-error">
          {error}
        </p>
      )}
      {result && (
        <p role="status">
          Scored {result.rows.toLocaleString()} rows into {result.output}. New
          column{result.probability ? "s" : ""}: {result.prediction}
          {result.probability ? `, ${result.probability}` : ""}.
        </p>
      )}
      <div className="neural-run-buttons">
        <button
          type="button"
          className="button primary"
          disabled={disabled || Boolean(issue) || job !== null}
          onClick={() => void handleScore()}
        >
          Score…
        </button>
        <button
          type="button"
          className="button secondary"
          disabled={!job?.id}
          onClick={() => {
            if (job?.id)
              void native.cancel(job.id).catch((problem: unknown) => {
                if (mounted.current) setError(errorMessage(problem));
              });
          }}
        >
          Cancel scoring
        </button>
      </div>
    </div>
  );
}
