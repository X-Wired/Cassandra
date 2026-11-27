import type { MlModel } from "./mlTypes";

const range = (value: unknown, min: number, max: number) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;
const integer = (value: unknown, min: number, max: number) =>
  range(value, min, max) && Number.isInteger(value);
const oneOf = (value: unknown, ...options: string[]) =>
  typeof value === "string" && options.includes(value);

// Keep these wire names and parameter limits in sync with app::ml::Model.
const algorithms = [
  "logistic_regression",
  "ridge",
  "random_forest",
  "linear_regression",
  "lasso",
  "elastic_net",
  "decision_tree",
  "extra_trees",
  "gradient_boosting",
  "k_nearest_neighbors",
  "svm_classifier",
  "svm_regressor",
  "gaussian_naive_bayes",
  "k_means",
  "gaussian_mixture",
  "mini_batch_k_means",
  "bisecting_k_means",
  "mean_shift",
] as const satisfies readonly MlModel["algorithm"][];

export const isMlAlgorithm = (value: unknown): value is MlModel["algorithm"] =>
  algorithms.some((algorithm) => algorithm === value);

export function isMlModel(value: unknown): value is MlModel {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const v = value as Record<string, unknown>;
  const svm = () =>
    range(v.c, 0.001, 1000) &&
    oneOf(v.kernel, "linear", "rbf", "poly") &&
    oneOf(v.gamma, "scale", "auto") &&
    integer(v.degree, 2, 5);
  switch (v.algorithm) {
    case "logistic_regression":
      return range(v.c, 0.001, 1000);
    case "ridge":
      return range(v.alpha, 0.001, 1000);
    case "linear_regression":
      return typeof v.fit_intercept === "boolean";
    case "lasso":
      return range(v.alpha, 0.001, 1000) && integer(v.max_iter, 100, 10000);
    case "elastic_net":
      return (
        range(v.alpha, 0.001, 1000) &&
        range(v.l1_ratio, 0.01, 1) &&
        integer(v.max_iter, 100, 10000)
      );
    case "random_forest":
      return integer(v.trees, 10, 200) && integer(v.depth, 2, 16);
    case "decision_tree":
      return integer(v.depth, 2, 16) && integer(v.min_samples_leaf, 1, 100);
    case "extra_trees":
      return (
        integer(v.trees, 10, 200) &&
        integer(v.depth, 2, 16) &&
        integer(v.min_samples_leaf, 1, 100)
      );
    case "gradient_boosting":
      return (
        integer(v.estimators, 10, 200) &&
        integer(v.depth, 1, 8) &&
        range(v.learning_rate, 0.001, 1) &&
        range(v.subsample, 0.1, 1)
      );
    case "k_nearest_neighbors":
      return (
        integer(v.neighbors, 1, 100) &&
        oneOf(v.weights, "uniform", "distance") &&
        integer(v.p, 1, 2)
      );
    case "svm_classifier":
      return svm();
    case "svm_regressor":
      return svm() && range(v.epsilon, 0.001, 10);
    case "gaussian_naive_bayes":
      return range(v.var_smoothing, 1e-12, 1e-3);
    case "k_means":
    case "gaussian_mixture":
      return integer(v.clusters, 2, 20);
    case "mini_batch_k_means":
      return (
        integer(v.clusters, 2, 20) &&
        integer(v.batch_size, 16, 8192) &&
        integer(v.max_iter, 10, 1000)
      );
    case "bisecting_k_means":
      return (
        integer(v.clusters, 2, 20) &&
        oneOf(v.strategy, "biggest_inertia", "largest_cluster") &&
        integer(v.max_iter, 10, 1000)
      );
    case "mean_shift":
      return (
        range(v.bandwidth, 0.01, 100) &&
        typeof v.bin_seeding === "boolean" &&
        integer(v.max_iter, 10, 1000)
      );
    default:
      return false;
  }
}
