import type {
  MlJoin,
  MlModel,
  MlSplit,
  MlTask,
} from "../../shared/native/mlTypes";
import type { CatalogEntry, SourceMetadata } from "../../shared/native/types";
import { isMlModel } from "../../shared/native/mlModels";

export const taskNames: Record<MlTask, string> = {
  classification: "Classification",
  regression: "Regression",
  clustering: "Clustering",
};
export const modelNames: Record<MlModel["algorithm"], string> = {
  logistic_regression: "Logistic Regression",
  ridge: "Ridge",
  random_forest: "Random Forest",
  linear_regression: "Linear Regression",
  lasso: "Lasso",
  elastic_net: "Elastic Net",
  decision_tree: "Decision Tree",
  extra_trees: "Extra Trees",
  gradient_boosting: "Gradient Boosting",
  k_nearest_neighbors: "K-Nearest Neighbors",
  svm_classifier: "Support Vector Classifier",
  svm_regressor: "Support Vector Regressor",
  gaussian_naive_bayes: "Gaussian Naive Bayes",
  k_means: "K-Means",
  gaussian_mixture: "Gaussian Mixture",
  mini_batch_k_means: "Mini-Batch K-Means",
  bisecting_k_means: "Bisecting K-Means",
  mean_shift: "Mean Shift",
};
const sharedSupervisedModels: MlModel[] = [
  { algorithm: "decision_tree", depth: 8, min_samples_leaf: 1 },
  { algorithm: "extra_trees", trees: 100, depth: 12, min_samples_leaf: 1 },
  {
    algorithm: "gradient_boosting",
    estimators: 100,
    depth: 3,
    learning_rate: 0.1,
    subsample: 1,
  },
  { algorithm: "k_nearest_neighbors", neighbors: 5, weights: "uniform", p: 2 },
];
export const modelOptions: Record<MlTask, MlModel[]> = {
  classification: [
    { algorithm: "logistic_regression", c: 1 },
    { algorithm: "random_forest", trees: 100, depth: 12 },
    ...sharedSupervisedModels,
    {
      algorithm: "svm_classifier",
      c: 1,
      kernel: "rbf",
      gamma: "scale",
      degree: 3,
    },
    { algorithm: "gaussian_naive_bayes", var_smoothing: 1e-9 },
  ],
  regression: [
    { algorithm: "ridge", alpha: 1 },
    { algorithm: "random_forest", trees: 100, depth: 12 },
    { algorithm: "linear_regression", fit_intercept: true },
    { algorithm: "lasso", alpha: 1, max_iter: 1000 },
    { algorithm: "elastic_net", alpha: 1, l1_ratio: 0.5, max_iter: 1000 },
    ...sharedSupervisedModels,
    {
      algorithm: "svm_regressor",
      c: 1,
      kernel: "rbf",
      gamma: "scale",
      degree: 3,
      epsilon: 0.1,
    },
  ],
  clustering: [
    { algorithm: "k_means", clusters: 3 },
    { algorithm: "gaussian_mixture", clusters: 3 },
    {
      algorithm: "mini_batch_k_means",
      clusters: 3,
      batch_size: 1024,
      max_iter: 100,
    },
    {
      algorithm: "bisecting_k_means",
      clusters: 3,
      strategy: "biggest_inertia",
      max_iter: 300,
    },
    { algorithm: "mean_shift", bandwidth: 1, bin_seeding: true, max_iter: 300 },
  ],
};

export type MlColumn = {
  name: string;
  label: string;
  dtype: string;
  unavailableReason?: string;
};
export type Inspections = Record<string, SourceMetadata>;
export const qualified = (id: string, name: string) => id + ":" + name;
// The native ML loader casts categorical columns to text before combining data.
export const trainingType = (dtype: string) =>
  dtype.startsWith("Categorical") ? "String" : dtype;

export function columnsFor(
  sources: CatalogEntry[],
  metadata: Inspections,
  mode: "append" | "join",
): MlColumn[] {
  if (!sources.length || sources.some(({ id }) => !metadata[id])) return [];
  if (mode === "join") {
    return sources.flatMap((source) =>
      metadata[source.id].columns.map(([name, dtype]) => ({
        name: qualified(source.id, name),
        label: source.alias + " · " + name,
        dtype,
      })),
    );
  }
  const names = new Set(
    sources.flatMap(({ id }) => metadata[id].columns.map(([name]) => name)),
  );
  return [...names].map((name) => {
    const dtypes = sources.map(
      ({ id }) => metadata[id].columns.find(([column]) => column === name)?.[1],
    );
    const distinct = new Set(
      dtypes.flatMap((dtype) =>
        dtype && dtype !== "Null" ? [trainingType(dtype)] : [],
      ),
    );
    return {
      name,
      label: name,
      dtype: dtypes.find((dtype) => dtype && dtype !== "Null") ?? "Null",
      unavailableReason: dtypes.some((dtype) => !dtype)
        ? "Not present in every selected source."
        : distinct.size > 1
          ? "Types differ between the selected sources."
          : undefined,
    };
  });
}

export const blankJoin = (source_id: string): MlJoin => ({
  source_id,
  how: "left",
  cardinality: "many_to_one",
  keys: [{ left: "", right: "" }],
});
export function validJoins(base: string, joins: MlJoin[], columns: MlColumn[]) {
  const joined = [base];
  return (
    Boolean(base) &&
    joins.length > 0 &&
    joins.every((step) => {
      const left = new Set<string>(),
        right = new Set<string>();
      const valid = step.keys.every((key) => {
        const l = columns.find(({ name }) => name === key.left);
        const r = columns.find(
          ({ name }) => name === qualified(step.source_id, key.right),
        );
        if (
          !l ||
          !r ||
          columnIssue(l) ||
          columnIssue(r) ||
          trainingType(l.dtype) !== trainingType(r.dtype) ||
          !joined.includes(key.left.split(":")[0]) ||
          left.has(key.left) ||
          right.has(key.right)
        )
          return false;
        left.add(key.left);
        right.add(key.right);
        return true;
      });
      joined.push(step.source_id);
      return valid && step.keys.length > 0;
    })
  );
}

export const isNumeric = (dtype: string) => /^(U?Int|Float)/.test(dtype);
export const isTemporal = (dtype: string) =>
  /^(Date|Datetime|String)/.test(dtype);
export const isPredictor = (dtype: string) =>
  /^(U?Int|Float|Boolean|String|Categorical|Date|Datetime|Null)/.test(dtype);
export const isClass = (dtype: string) =>
  /^(U?Int|Float|Boolean|String|Categorical)/.test(dtype);

export function columnIssue(column: MlColumn): string {
  return (
    column.unavailableReason ||
    (isPredictor(column.dtype)
      ? ""
      : "This type is not supported by Machine Learning.")
  );
}

export function predictorIssue(column: MlColumn): string {
  return (
    columnIssue(column) ||
    (column.dtype === "Null" ? "This column has no usable values." : "")
  );
}

export function targetIssue(column: MlColumn, task: MlTask): string {
  return (
    columnIssue(column) ||
    (task === "regression"
      ? isNumeric(column.dtype)
        ? ""
        : "Regression requires a numeric target."
      : isClass(column.dtype)
        ? ""
        : "Classification requires text, numeric or boolean labels.")
  );
}

export function evaluationIssue(
  column: MlColumn,
  kind: Exclude<MlSplit["kind"], "random">,
): string {
  return (
    columnIssue(column) ||
    (kind === "temporal"
      ? isTemporal(trainingType(column.dtype))
        ? ""
        : "Temporal splits require dates or ISO-8601 text."
      : isClass(column.dtype) || isTemporal(column.dtype)
        ? ""
        : "Group splits require text, numeric, boolean or date values.")
  );
}

export function validModel(model: MlModel) {
  return isMlModel(model);
}
