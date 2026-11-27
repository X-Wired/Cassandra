import type { MlModel, MlSplit, MlTask } from "../../shared/native/mlTypes";
import { ColumnChoice } from "./MlDataSettings";
import {
  evaluationIssue,
  modelNames,
  modelOptions,
  taskNames,
  targetIssue,
  type MlColumn,
} from "./mlSettings";

export function NumberSetting({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number | "any";
  onChange: (value: number) => void;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isNaN(value) ? "" : value}
        aria-invalid={
          !Number.isFinite(value) ||
          value < min ||
          value > max ||
          (step === 1 && !Number.isInteger(value))
        }
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      />
    </label>
  );
}

function ChoiceSetting<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <label>
      {label}
      <select
        value={value}
        onChange={(event) => {
          const option = options.find(
            ({ value }) => value === event.currentTarget.value,
          );
          if (option) onChange(option.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Parameters({
  model,
  onChange,
}: {
  model: MlModel;
  onChange: (model: MlModel) => void;
}) {
  if (model.algorithm === "logistic_regression")
    return (
      <NumberSetting
        label="Inverse regularization (C)"
        value={model.c}
        min={0.001}
        max={1000}
        step={0.001}
        onChange={(c) => onChange({ ...model, c })}
      />
    );
  if (model.algorithm === "linear_regression")
    return (
      <label className="ml-check">
        <input
          type="checkbox"
          checked={model.fit_intercept}
          onChange={(event) =>
            onChange({ ...model, fit_intercept: event.currentTarget.checked })
          }
        />
        <span>Fit intercept</span>
      </label>
    );
  if (
    model.algorithm === "ridge" ||
    model.algorithm === "lasso" ||
    model.algorithm === "elastic_net"
  )
    return (
      <div className="ml-parameters">
        <NumberSetting
          label="Regularization (alpha)"
          value={model.alpha}
          min={0.001}
          max={1000}
          step={0.001}
          onChange={(alpha) => onChange({ ...model, alpha })}
        />
        {model.algorithm === "elastic_net" && (
          <NumberSetting
            label="L1 ratio"
            value={model.l1_ratio}
            min={0.01}
            max={1}
            step={0.01}
            onChange={(l1_ratio) => onChange({ ...model, l1_ratio })}
          />
        )}
        {model.algorithm !== "ridge" && (
          <NumberSetting
            label="Maximum iterations"
            value={model.max_iter}
            min={100}
            max={10000}
            onChange={(max_iter) => onChange({ ...model, max_iter })}
          />
        )}
      </div>
    );
  if (
    model.algorithm === "random_forest" ||
    model.algorithm === "extra_trees" ||
    model.algorithm === "decision_tree"
  )
    return (
      <div className="ml-parameters">
        {model.algorithm !== "decision_tree" && (
          <NumberSetting
            label="Trees"
            value={model.trees}
            min={10}
            max={200}
            onChange={(trees) => onChange({ ...model, trees })}
          />
        )}
        <NumberSetting
          label="Maximum depth"
          value={model.depth}
          min={2}
          max={16}
          onChange={(depth) => onChange({ ...model, depth })}
        />
        {model.algorithm !== "random_forest" && (
          <NumberSetting
            label="Minimum samples per leaf"
            value={model.min_samples_leaf}
            min={1}
            max={100}
            onChange={(min_samples_leaf) =>
              onChange({ ...model, min_samples_leaf })
            }
          />
        )}
      </div>
    );
  if (model.algorithm === "gradient_boosting")
    return (
      <div className="ml-parameters">
        <NumberSetting
          label="Estimators"
          value={model.estimators}
          min={10}
          max={200}
          onChange={(estimators) => onChange({ ...model, estimators })}
        />
        <NumberSetting
          label="Maximum depth"
          value={model.depth}
          min={1}
          max={8}
          onChange={(depth) => onChange({ ...model, depth })}
        />
        <NumberSetting
          label="Learning rate"
          value={model.learning_rate}
          min={0.001}
          max={1}
          step={0.001}
          onChange={(learning_rate) => onChange({ ...model, learning_rate })}
        />
        <NumberSetting
          label="Training fraction per stage"
          value={model.subsample}
          min={0.1}
          max={1}
          step={0.01}
          onChange={(subsample) => onChange({ ...model, subsample })}
        />
      </div>
    );
  if (model.algorithm === "k_nearest_neighbors")
    return (
      <div className="ml-parameters">
        <NumberSetting
          label="Neighbors"
          value={model.neighbors}
          min={1}
          max={100}
          onChange={(neighbors) => onChange({ ...model, neighbors })}
        />
        <ChoiceSetting
          label="Neighbor weights"
          value={model.weights}
          options={[
            { value: "uniform", label: "Uniform" },
            { value: "distance", label: "By distance" },
          ]}
          onChange={(weights) => onChange({ ...model, weights })}
        />
        <label>
          Distance metric
          <select
            value={model.p}
            onChange={(event) =>
              onChange({ ...model, p: Number(event.currentTarget.value) })
            }
          >
            <option value={2}>Euclidean</option>
            <option value={1}>Manhattan</option>
          </select>
        </label>
        <p className="ml-muted">
          Neighbors must not exceed the number of training rows.
        </p>
      </div>
    );
  if (
    model.algorithm === "svm_classifier" ||
    model.algorithm === "svm_regressor"
  )
    return (
      <div className="ml-parameters">
        <NumberSetting
          label="Inverse regularization (C)"
          value={model.c}
          min={0.001}
          max={1000}
          step={0.001}
          onChange={(c) => onChange({ ...model, c })}
        />
        <ChoiceSetting
          label="Kernel"
          value={model.kernel}
          options={[
            { value: "rbf", label: "Radial basis function (RBF)" },
            { value: "linear", label: "Linear" },
            { value: "poly", label: "Polynomial" },
          ]}
          onChange={(kernel) => onChange({ ...model, kernel })}
        />
        {model.kernel !== "linear" && (
          <ChoiceSetting
            label="Kernel coefficient (gamma)"
            value={model.gamma}
            options={[
              { value: "scale", label: "Scale with feature variance" },
              { value: "auto", label: "Inverse feature count" },
            ]}
            onChange={(gamma) => onChange({ ...model, gamma })}
          />
        )}
        {model.kernel === "poly" && (
          <NumberSetting
            label="Polynomial degree"
            value={model.degree}
            min={2}
            max={5}
            onChange={(degree) => onChange({ ...model, degree })}
          />
        )}
        {model.algorithm === "svm_regressor" && (
          <NumberSetting
            label="Epsilon tolerance"
            value={model.epsilon}
            min={0.001}
            max={10}
            step={0.001}
            onChange={(epsilon) => onChange({ ...model, epsilon })}
          />
        )}
      </div>
    );
  if (model.algorithm === "gaussian_naive_bayes")
    return (
      <NumberSetting
        label="Variance smoothing"
        value={model.var_smoothing}
        min={1e-12}
        max={1e-3}
        step="any"
        onChange={(var_smoothing) => onChange({ ...model, var_smoothing })}
      />
    );
  if (model.algorithm === "mean_shift")
    return (
      <div className="ml-parameters">
        <NumberSetting
          label="Bandwidth"
          value={model.bandwidth}
          min={0.01}
          max={100}
          step={0.01}
          onChange={(bandwidth) => onChange({ ...model, bandwidth })}
        />
        <NumberSetting
          label="Maximum iterations"
          value={model.max_iter}
          min={10}
          max={1000}
          onChange={(max_iter) => onChange({ ...model, max_iter })}
        />
        <label className="ml-check">
          <input
            type="checkbox"
            checked={model.bin_seeding}
            onChange={(event) =>
              onChange({ ...model, bin_seeding: event.currentTarget.checked })
            }
          />
          <span>Use binned seeds</span>
        </label>
        <p className="ml-muted">
          Finds the number of clusters from the bandwidth. Increase it if more
          than 20 clusters are found.
        </p>
      </div>
    );
  return (
    <div className="ml-parameters">
      <NumberSetting
        label={
          model.algorithm === "gaussian_mixture" ? "Components" : "Clusters"
        }
        value={model.clusters}
        min={2}
        max={20}
        onChange={(clusters) => onChange({ ...model, clusters })}
      />
      {model.algorithm === "mini_batch_k_means" && (
        <NumberSetting
          label="Batch size"
          value={model.batch_size}
          min={16}
          max={8192}
          onChange={(batch_size) => onChange({ ...model, batch_size })}
        />
      )}
      {(model.algorithm === "mini_batch_k_means" ||
        model.algorithm === "bisecting_k_means") && (
        <NumberSetting
          label="Maximum iterations"
          value={model.max_iter}
          min={10}
          max={1000}
          onChange={(max_iter) => onChange({ ...model, max_iter })}
        />
      )}
      {model.algorithm === "bisecting_k_means" && (
        <ChoiceSetting
          label="Bisection strategy"
          value={model.strategy}
          options={[
            { value: "biggest_inertia", label: "Highest inertia" },
            { value: "largest_cluster", label: "Largest cluster" },
          ]}
          onChange={(strategy) => onChange({ ...model, strategy })}
        />
      )}
    </div>
  );
}

export function MlModelSettings({
  task,
  onTask,
  columns,
  target,
  splitColumn,
  onTarget,
  models,
  onModels,
  columnsMessage,
  onChooseSources,
}: {
  task: MlTask;
  onTask: (task: MlTask) => void;
  columns: MlColumn[];
  target: string;
  splitColumn: string;
  onTarget: (name: string) => void;
  models: MlModel[];
  onModels: (models: MlModel[]) => void;
  columnsMessage: string;
  onChooseSources: () => void;
}) {
  const getTargetIssue = (column: MlColumn) =>
    targetIssue(column, task) ||
    (column.name === splitColumn ? "Used for the evaluation split." : "");
  const hasTargetColumns = columns.some((column) => !getTargetIssue(column));
  return (
    <div className="ml-settings">
      <label>
        Task
        <select
          value={task}
          onChange={(event) => {
            const value = event.target.value;
            if (
              value === "classification" ||
              value === "regression" ||
              value === "clustering"
            )
              onTask(value);
          }}
        >
          {Object.entries(taskNames).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {task !== "clustering" && (
        <>
          <ColumnChoice
            label="Target column"
            columns={columns}
            value={target}
            onChange={onTarget}
            emptyLabel="No target columns available"
            getIssue={getTargetIssue}
          />
          {!hasTargetColumns && (
            <div className="ml-column-notice">
              <p className="ml-muted" role="status">
                {columnsMessage ||
                  (columns.some((column) => !targetIssue(column, task))
                    ? "Choose a different evaluation column to make a target available."
                    : task === "regression"
                      ? "The selected data has no numeric target columns. Choose a source with a numeric target."
                      : "The selected data has no target columns for classification. Choose a source with text, numeric or boolean labels.")}
              </p>
              <button
                type="button"
                className="button secondary small"
                onClick={onChooseSources}
              >
                Choose sources in Data
              </button>
            </div>
          )}
        </>
      )}
      <fieldset>
        <legend>Choose models</legend>
        {modelOptions[task].map((option) => {
          const model = models.find(
            ({ algorithm }) => algorithm === option.algorithm,
          );
          return (
            <div className="ml-model-option" key={option.algorithm}>
              <label className="ml-check">
                <input
                  type="checkbox"
                  checked={Boolean(model)}
                  onChange={(event) =>
                    onModels(
                      event.target.checked
                        ? [...models, option]
                        : models.filter(
                            ({ algorithm }) => algorithm !== option.algorithm,
                          ),
                    )
                  }
                />
                <span>{modelNames[option.algorithm]}</span>
              </label>
              {model && (
                <fieldset className="ml-model-parameters">
                  <legend>{modelNames[model.algorithm]} options</legend>
                  <Parameters
                    model={model}
                    onChange={(next) =>
                      onModels(
                        models.map((current) =>
                          current.algorithm === model.algorithm
                            ? next
                            : current,
                        ),
                      )
                    }
                  />
                </fieldset>
              )}
            </div>
          );
        })}
      </fieldset>
    </div>
  );
}

export function MlEvaluationSettings({
  task,
  split,
  seed,
  columns,
  target,
  onSplit,
  onSeed,
}: {
  task: MlTask;
  split: MlSplit;
  seed: number;
  columns: MlColumn[];
  target: string;
  onSplit: (split: MlSplit) => void;
  onSeed: (seed: number) => void;
}) {
  const getEvaluationIssue = (column: MlColumn, kind: "temporal" | "group") =>
    evaluationIssue(column, kind) ||
    (column.name === target ? "Used as the target." : "");
  const hasColumnsFor = (kind: "temporal" | "group") =>
    columns.some((column) => !getEvaluationIssue(column, kind));
  return (
    <div className="ml-settings">
      <label>
        Split strategy
        <select
          value={split.kind}
          onChange={(event) => {
            const kind = event.target.value;
            if (kind === "group" || kind === "temporal") {
              if (hasColumnsFor(kind))
                onSplit({ kind, test_percent: split.test_percent, column: "" });
            } else
              onSplit({ kind: "random", test_percent: split.test_percent });
          }}
        >
          <option value="random">
            Random{task === "classification" ? " (stratified)" : ""}
          </option>
          <option
            value="temporal"
            disabled={!hasColumnsFor("temporal")}
            title={
              !hasColumnsFor("temporal")
                ? "No compatible time column is available."
                : undefined
            }
          >
            Temporal
          </option>
          <option
            value="group"
            disabled={!hasColumnsFor("group")}
            title={
              !hasColumnsFor("group")
                ? "No compatible group column is available."
                : undefined
            }
          >
            By group
          </option>
        </select>
      </label>
      {split.kind !== "random" && (
        <ColumnChoice
          label={split.kind === "temporal" ? "Time column" : "Group column"}
          columns={columns}
          value={split.column}
          onChange={(column) => onSplit({ ...split, column })}
          getIssue={(column) =>
            getEvaluationIssue(
              column,
              split.kind === "temporal" ? "temporal" : "group",
            )
          }
        />
      )}
      <div className="ml-inline">
        <NumberSetting
          label={split.kind === "group" ? "Test groups (%)" : "Test rows (%)"}
          min={10}
          max={50}
          value={split.test_percent}
          onChange={(test_percent) => onSplit({ ...split, test_percent })}
        />
        <NumberSetting
          label="Random seed"
          min={0}
          max={4294967295}
          value={seed}
          onChange={onSeed}
        />
      </div>
      <p className="ml-muted">
        {split.kind === "random"
          ? "Use a group or temporal split when rows repeat entities or follow time."
          : split.kind === "group"
            ? "Each group stays in one partition. The percentage of test rows can vary with group size."
            : "The test partition contains the latest dates. Ties at the cutoff stay together."}
      </p>
      <p className="ml-muted">
        Choose predictors that would be available at prediction time.
      </p>
    </div>
  );
}
