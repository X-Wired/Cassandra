import { Channel, invoke } from "@tauri-apps/api/core";
import { decode, isReadOptions, record } from "./decode";
import type { CatalogEntry, Fingerprint, StorageMode } from "./types";

export const engines = ["pytorch", "tensorflow"] as const;
export const tasks = ["classification", "regression"] as const;
export const activations = ["relu", "tanh", "sigmoid"] as const;
export const optimizers = ["adam", "sgd"] as const;
export const clusterInitializations = ["k_means_plus_plus", "random"] as const;
export const clusterFeatures = ["distances", "membership"] as const;
export type NeuralEngine = (typeof engines)[number];
export type NeuralTask = (typeof tasks)[number];
export type NeuralLayer = {
  units: number;
  activation: (typeof activations)[number];
};
export type NeuralTraining = {
  optimizer: (typeof optimizers)[number];
  learning_rate: number;
  epochs: number;
  batch_size: number;
  seed: number;
  validation_percent: number;
  test_percent: number;
};
export type NeuralKMeans = {
  clusters: number;
  initialization: (typeof clusterInitializations)[number];
  features: (typeof clusterFeatures)[number];
  max_iterations: number;
};
export type NeuralOverfitting = {
  dropout_rate: number;
  l2: number;
  early_stopping: { patience: number; min_delta: number } | null;
};
export type NeuralDataOptions = {
  k_means: NeuralKMeans | null;
  overfitting: NeuralOverfitting | null;
};
export type NeuralModelSelection = {
  best_epoch: number;
  stopped_early: boolean;
};
export type NeuralRequest = {
  engine: NeuralEngine;
  device: string;
  task: NeuralTask;
  source: CatalogEntry & { fingerprint: Fingerprint };
  predictors: string[];
  target: string;
  hidden_layers: NeuralLayer[];
  training: NeuralTraining;
  data_options?: NeuralDataOptions | null;
};
export type NeuralScope =
  | { kind: "project"; path: string; storage_mode: StorageMode }
  | { kind: "session"; id: string };
export type NeuralDevice = { id: string; label: string };
export type NeuralCapabilities = {
  engine: NeuralEngine;
  version: string | null;
  devices: NeuralDevice[];
  error: string | null;
  data_techniques?: boolean;
  text_predictors?: boolean;
  scoring?: boolean;
};
export type NeuralScoring = {
  rows: number;
  prediction: string;
  probability: string | null;
  output: string;
};
export type NeuralPartitions = {
  train_rows: number;
  validation_rows: number;
  test_rows: number;
  excluded_rows: number;
  labels: string[];
};
export type NeuralEpoch = {
  epoch: number;
  train_loss: number;
  validation_loss: number;
  train_score: number;
  validation_score: number;
};
export type NeuralProgress =
  | { kind: "device"; device: NeuralDevice }
  | ({ kind: "prepared" } & NeuralPartitions)
  | ({ kind: "epoch" } & NeuralEpoch)
  | { kind: "evaluating" };
export type NeuralSummary = {
  id: string;
  started_unix_ms: number;
  engine: NeuralEngine;
  task: NeuralTask;
  status: "succeeded" | "failed" | "cancelled";
  source_alias: string;
};
export type NeuralEvaluation =
  | {
      kind: "classification";
      accuracy: number;
      macro_f1: number;
      matrix: number[][];
    }
  | {
      kind: "regression";
      mae: number;
      rmse: number;
      points: [number, number][];
    };
export type NeuralReport = {
  protocol: 1;
  summary: NeuralSummary;
  request: NeuralRequest;
  version: string | null;
  device: NeuralDevice | null;
  partitions: NeuralPartitions | null;
  epochs: NeuralEpoch[];
  outcome: {
    evaluation: NeuralEvaluation;
    weights: number[][][];
    selection?: NeuralModelSelection | null;
  } | null;
  error: string | null;
};

const text = (value: unknown): value is string => typeof value === "string";
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const count = (value: unknown): value is number =>
  finite(value) && Number.isSafeInteger(value) && value >= 0;
const choice = <T extends string>(
  values: readonly T[],
  value: unknown,
): value is T => values.some((option) => option === value);
const list = <T>(
  value: unknown,
  guard: (entry: unknown) => entry is T,
  limit: number,
): value is T[] =>
  Array.isArray(value) && value.length <= limit && value.every(guard);
const optional = <T>(
  value: unknown,
  guard: (entry: unknown) => entry is T,
): value is T | null => value === null || guard(value);
const isDevice = (value: unknown): value is NeuralDevice =>
  record(value) &&
  text(value.id) &&
  /^(cpu|cuda:\d{1,3})$/.test(value.id) &&
  text(value.label) &&
  value.label.length > 0 &&
  value.label.length <= 256;
const isPartitions = (value: unknown): value is NeuralPartitions =>
  record(value) &&
  count(value.train_rows) &&
  count(value.validation_rows) &&
  count(value.test_rows) &&
  count(value.excluded_rows) &&
  list(value.labels, text, 20);
const isEpoch = (value: unknown): value is NeuralEpoch =>
  record(value) &&
  count(value.epoch) &&
  value.epoch >= 1 &&
  value.epoch <= 200 &&
  finite(value.train_loss) &&
  finite(value.validation_loss) &&
  finite(value.train_score) &&
  finite(value.validation_score);
export const isNeuralProgress = (value: unknown): value is NeuralProgress =>
  record(value) &&
  ((value.kind === "device" && isDevice(value.device)) ||
    (value.kind === "prepared" && isPartitions(value)) ||
    (value.kind === "epoch" && isEpoch(value)) ||
    value.kind === "evaluating");
const isCapabilities = (value: unknown): value is NeuralCapabilities =>
  record(value) &&
  choice(engines, value.engine) &&
  optional(value.version, text) &&
  list(value.devices, isDevice, 33) &&
  optional(value.error, text) &&
  [value.data_techniques, value.text_predictors, value.scoring].every(
    (flag) => flag === undefined || typeof flag === "boolean",
  );
const isSummary = (value: unknown): value is NeuralSummary =>
  record(value) &&
  text(value.id) &&
  /^[\d-]{1,120}$/.test(value.id) &&
  count(value.started_unix_ms) &&
  choice(engines, value.engine) &&
  choice(tasks, value.task) &&
  choice(["succeeded", "failed", "cancelled"], value.status) &&
  text(value.source_alias);
const isLayer = (value: unknown): value is NeuralLayer =>
  record(value) &&
  count(value.units) &&
  value.units >= 1 &&
  value.units <= 256 &&
  choice(activations, value.activation);
const isKMeans = (value: unknown): value is NeuralKMeans =>
  record(value) &&
  count(value.clusters) &&
  value.clusters >= 2 &&
  value.clusters <= 32 &&
  choice(clusterInitializations, value.initialization) &&
  choice(clusterFeatures, value.features) &&
  count(value.max_iterations) &&
  value.max_iterations >= 1 &&
  value.max_iterations <= 100;
const isEarlyStopping = (
  value: unknown,
): value is NonNullable<NeuralOverfitting["early_stopping"]> =>
  record(value) &&
  count(value.patience) &&
  value.patience >= 1 &&
  value.patience <= 200 &&
  finite(value.min_delta) &&
  value.min_delta >= 0;
const isOverfitting = (value: unknown): value is NeuralOverfitting =>
  record(value) &&
  finite(value.dropout_rate) &&
  value.dropout_rate >= 0 &&
  value.dropout_rate <= 0.9 &&
  finite(value.l2) &&
  value.l2 >= 0 &&
  value.l2 <= 1 &&
  optional(value.early_stopping, isEarlyStopping);
const isDataOptions = (value: unknown): value is NeuralDataOptions =>
  record(value) &&
  optional(value.k_means, isKMeans) &&
  optional(value.overfitting, isOverfitting);
const isRequest = (value: unknown): value is NeuralRequest =>
  record(value) &&
  choice(engines, value.engine) &&
  choice(tasks, value.task) &&
  text(value.device) &&
  text(value.target) &&
  list(value.predictors, text, 128) &&
  list(value.hidden_layers, isLayer, 8) &&
  (value.data_options === undefined ||
    optional(value.data_options, isDataOptions)) &&
  record(value.training) &&
  choice(optimizers, value.training.optimizer) &&
  finite(value.training.learning_rate) &&
  count(value.training.epochs) &&
  count(value.training.batch_size) &&
  count(value.training.seed) &&
  count(value.training.validation_percent) &&
  count(value.training.test_percent) &&
  record(value.source) &&
  text(value.source.id) &&
  text(value.source.alias) &&
  text(value.source.path) &&
  isReadOptions(value.source.read_options) &&
  record(value.source.fingerprint) &&
  text(value.source.fingerprint.path) &&
  count(value.source.fingerprint.bytes) &&
  optional(value.source.fingerprint.modified_nanos, finite);
const isPoint = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every(finite);
const isCounts = (value: unknown): value is number[] => list(value, count, 20);
const isWeightsRow = (value: unknown): value is number[] =>
  list(value, finite, 24);
const isWeights = (value: unknown): value is number[][] =>
  list(value, isWeightsRow, 24);
const isSelection = (value: unknown): value is NeuralModelSelection =>
  record(value) &&
  count(value.best_epoch) &&
  value.best_epoch >= 1 &&
  value.best_epoch <= 200 &&
  typeof value.stopped_early === "boolean";
const isOutcome = (
  value: unknown,
): value is NonNullable<NeuralReport["outcome"]> => {
  if (
    !record(value) ||
    !list(value.weights, isWeights, 9) ||
    (value.selection !== undefined &&
      !optional(value.selection, isSelection)) ||
    !record(value.evaluation)
  )
    return false;
  const evaluation = value.evaluation;
  return evaluation.kind === "classification"
    ? finite(evaluation.accuracy) &&
        finite(evaluation.macro_f1) &&
        list(evaluation.matrix, isCounts, 20)
    : evaluation.kind === "regression" &&
        finite(evaluation.mae) &&
        finite(evaluation.rmse) &&
        list(evaluation.points, isPoint, 500);
};
export const isNeuralReport = (value: unknown): value is NeuralReport =>
  record(value) &&
  value.protocol === 1 &&
  isSummary(value.summary) &&
  isRequest(value.request) &&
  optional(value.version, text) &&
  optional(value.device, isDevice) &&
  optional(value.partitions, isPartitions) &&
  list(value.epochs, isEpoch, 200) &&
  optional(value.outcome, isOutcome) &&
  optional(value.error, text);

async function call<T>(
  command: string,
  args: Record<string, unknown>,
  guard: (value: unknown) => value is T,
) {
  return decode(await invoke<unknown>(command, args), guard, command);
}

export function neuralRunId(result: unknown) {
  return record(result) && record(result.run) && text(result.run.id)
    ? result.run.id
    : null;
}

export function neuralScoringResult(result: unknown): NeuralScoring | null {
  return record(result) &&
    count(result.rows) &&
    text(result.prediction) &&
    optional(result.probability, text) &&
    text(result.output)
    ? {
        rows: result.rows,
        prediction: result.prediction,
        probability: result.probability,
        output: result.output,
      }
    : null;
}

export const neuralNative = {
  capabilities: (engine: NeuralEngine) =>
    call("get_neural_capabilities", { engine }, isCapabilities),
  start(
    request: NeuralRequest,
    scope: NeuralScope,
    accept: (event: NeuralProgress) => void,
    reportError: (error: unknown) => void,
  ) {
    const onProgress = new Channel<unknown>();
    onProgress.onmessage = (event) => {
      try {
        accept(decode(event, isNeuralProgress, "neural progress"));
      } catch (error) {
        reportError(error);
      }
    };
    return call("start_neural_training", { request, scope, onProgress }, text);
  },
  history: (scope: NeuralScope) =>
    call("list_neural_runs", { scope }, (value): value is NeuralSummary[] =>
      list(value, isSummary, 100),
    ),
  report: (scope: NeuralScope, runId: string) =>
    call("get_neural_run", { scope, runId }, isNeuralReport),
  score: (
    scope: NeuralScope,
    runId: string,
    source: CatalogEntry & { fingerprint: Fingerprint },
    output: string,
  ) =>
    call("start_neural_scoring", { scope, runId, source, output }, text),
  exportModel: (scope: NeuralScope, runId: string, output: string) =>
    invoke<void>("export_neural_model", { scope, runId, output }),
  close: (id: string) => invoke<void>("close_neural_session", { id }),
};
