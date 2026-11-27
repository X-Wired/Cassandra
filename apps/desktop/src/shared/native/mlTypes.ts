import type { CatalogEntry, Fingerprint, StorageMode } from "./types";

export type MlTask = "classification" | "regression" | "clustering";
export type MlModel =
  | { algorithm: "logistic_regression"; c: number }
  | { algorithm: "ridge"; alpha: number }
  | { algorithm: "random_forest"; trees: number; depth: number }
  | { algorithm: "linear_regression"; fit_intercept: boolean }
  | { algorithm: "lasso"; alpha: number; max_iter: number }
  | {
      algorithm: "elastic_net";
      alpha: number;
      l1_ratio: number;
      max_iter: number;
    }
  | { algorithm: "decision_tree"; depth: number; min_samples_leaf: number }
  | {
      algorithm: "extra_trees";
      trees: number;
      depth: number;
      min_samples_leaf: number;
    }
  | {
      algorithm: "gradient_boosting";
      estimators: number;
      depth: number;
      learning_rate: number;
      subsample: number;
    }
  | {
      algorithm: "k_nearest_neighbors";
      neighbors: number;
      weights: "uniform" | "distance";
      p: number;
    }
  | {
      algorithm: "svm_classifier";
      c: number;
      kernel: "linear" | "rbf" | "poly";
      gamma: "scale" | "auto";
      degree: number;
    }
  | {
      algorithm: "svm_regressor";
      c: number;
      kernel: "linear" | "rbf" | "poly";
      gamma: "scale" | "auto";
      degree: number;
      epsilon: number;
    }
  | { algorithm: "gaussian_naive_bayes"; var_smoothing: number }
  | { algorithm: "k_means" | "gaussian_mixture"; clusters: number }
  | {
      algorithm: "mini_batch_k_means";
      clusters: number;
      batch_size: number;
      max_iter: number;
    }
  | {
      algorithm: "bisecting_k_means";
      clusters: number;
      strategy: "biggest_inertia" | "largest_cluster";
      max_iter: number;
    }
  | {
      algorithm: "mean_shift";
      bandwidth: number;
      bin_seeding: boolean;
      max_iter: number;
    };
export type MlSplit =
  | { kind: "random"; test_percent: number }
  | { kind: "temporal" | "group"; test_percent: number; column: string };
export type MlJoin = {
  source_id: string;
  how: "left" | "inner";
  cardinality: "one_to_one" | "one_to_many" | "many_to_one" | "many_to_many";
  keys: { left: string; right: string }[];
};
export type MlCombine =
  { kind: "append" } | { kind: "join"; base_id: string; steps: MlJoin[] };
export type MlRequest = {
  sources: CatalogEntry[];
  combine: MlCombine;
  task: MlTask;
  predictors: string[];
  target: string | null;
  split: MlSplit;
  seed: number;
  models: MlModel[];
};
export type MlScope =
  | { kind: "project"; path: string; storage_mode: StorageMode }
  | { kind: "session"; id: string };
export type MlCapabilities = {
  available: boolean;
  reason: string | null;
  protocol: number;
};
export type MlSummary = {
  id: string;
  started_unix_ms: number;
  task: MlTask;
  status: "succeeded" | "partial" | "failed" | "cancelled";
  models: MlModel["algorithm"][];
};
export type MlDiagnostic =
  | { kind: "classification"; labels: string[]; matrix: number[][] }
  | {
      kind: "regression";
      actual: number[];
      predicted: number[];
      residual: number[];
    }
  | {
      kind: "clustering";
      x: number[];
      y: number[];
      labels: number[];
      components: number;
      clusters: { label: number; count: number }[];
      silhouette_rows: number;
    };
export type MlModelResult = {
  metrics: Record<string, number | null>;
  diagnostic: MlDiagnostic | null;
  plots?: MlPlotData | null;
  error: string | null;
  warnings: string[];
};
export type MlPlotData = {
  features: { name: string; values: (number | null)[] }[];
  actual: number[] | null;
  predicted: number[];
  projection: { x: number[]; y: number[]; components: number } | null;
  importance: {
    method: "impurity" | "absolute_coefficient";
    features: { name: string; value: number }[];
  } | null;
};
export type MlReport = {
  protocol: 1;
  summary: MlSummary;
  request: MlRequest;
  fingerprints: Fingerprint[];
  snapshots: { original: Fingerprint; snapshot: string; sha256: string }[];
  sources: { source_id: string; rows: number }[];
  joins: {
    source_id: string;
    left_rows: number;
    right_rows: number;
    matched_left: number;
    matched_right: number;
    unmatched_left: number;
    unmatched_right: number;
    discarded_left: number;
    discarded_right: number;
    output_rows: number;
  }[];
  versions: Record<string, string>;
  training: {
    train_rows: number;
    test_rows: number;
    excluded_rows: number;
    features: { name: string; kind: "numeric" | "categorical" }[];
    models: MlModelResult[];
  } | null;
  error: string | null;
};
