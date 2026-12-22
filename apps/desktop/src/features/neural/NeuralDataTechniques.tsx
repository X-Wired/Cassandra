import {
  clusterFeatures,
  clusterInitializations,
  type NeuralDataOptions,
  type NeuralKMeans,
  type NeuralOverfitting,
} from "../../shared/native/neural";

const defaultKMeans: NeuralKMeans = {
  clusters: 3,
  initialization: "k_means_plus_plus",
  features: "distances",
  max_iterations: 50,
};
const defaultPrevention: NeuralOverfitting = {
  dropout_rate: 0,
  l2: 0,
  early_stopping: null,
};

export function KMeansSettings({
  settings,
  onChange,
}: {
  settings: NeuralKMeans | null;
  onChange: (settings: NeuralKMeans | null) => void;
}) {
  return (
    <div className="neural-settings neural-data-techniques">
      <label className="neural-toggle">
        <input
          type="checkbox"
          checked={settings !== null}
          onChange={(event) =>
            onChange(event.target.checked ? defaultKMeans : null)
          }
        />
        Add K-means features
      </label>
      <p>Fit clusters on standardized predictors from the training split.</p>
      {settings && (
        <>
          <label>
            Clusters
            <input
              type="number"
              min={2}
              max={32}
              step={1}
              value={settings.clusters}
              onChange={(event) =>
                onChange({ ...settings, clusters: Number(event.target.value) })
              }
            />
          </label>
          <label>
            Initialization
            <select
              value={settings.initialization}
              onChange={(event) => {
                const initialization = clusterInitializations.find(
                  (value) => value === event.target.value,
                );
                if (initialization) onChange({ ...settings, initialization });
              }}
            >
              <option value="k_means_plus_plus">K-means++</option>
              <option value="random">Random</option>
            </select>
          </label>
          <label>
            Derived features
            <select
              value={settings.features}
              onChange={(event) => {
                const features = clusterFeatures.find(
                  (value) => value === event.target.value,
                );
                if (features) onChange({ ...settings, features });
              }}
            >
              <option value="distances">Distance to each centroid</option>
              <option value="membership">One-hot cluster membership</option>
            </select>
          </label>
          <label>
            Maximum iterations
            <input
              type="number"
              min={1}
              max={100}
              step={1}
              value={settings.max_iterations}
              onChange={(event) =>
                onChange({
                  ...settings,
                  max_iterations: Number(event.target.value),
                })
              }
            />
          </label>
        </>
      )}
    </div>
  );
}

export function OverfittingSettings({
  settings,
  onChange,
}: {
  settings: NeuralOverfitting | null;
  onChange: (settings: NeuralOverfitting | null) => void;
}) {
  const prevention = settings ?? defaultPrevention;
  const early = prevention.early_stopping;
  const update = (patch: Partial<NeuralOverfitting>) => {
    const next = { ...prevention, ...patch };
    onChange(
      next.dropout_rate === 0 && next.l2 === 0 && next.early_stopping === null
        ? null
        : next,
    );
  };
  return (
    <div className="neural-settings neural-data-techniques">
      <label>
        Dropout rate
        <input
          type="number"
          min={0}
          max={0.9}
          step="any"
          value={prevention.dropout_rate}
          onChange={(event) =>
            update({ dropout_rate: Number(event.target.value) })
          }
        />
        <small>
          Randomly drops hidden activations during training. Use 0 to disable.
        </small>
      </label>
      <label>
        L2 strength
        <input
          type="number"
          min={0}
          max={1}
          step="any"
          value={prevention.l2}
          onChange={(event) => update({ l2: Number(event.target.value) })}
        />
        <small>Penalizes large weights. Use 0 to disable.</small>
      </label>
      <label className="neural-toggle">
        <input
          type="checkbox"
          checked={early !== null}
          onChange={(event) =>
            update({
              early_stopping: event.target.checked
                ? { patience: 5, min_delta: 0.0001 }
                : null,
            })
          }
        />
        Early stopping
      </label>
      {early && (
        <>
          <p>
            Monitors validation loss and restores the weights from its best
            epoch.
          </p>
          <label>
            Patience (epochs)
            <input
              type="number"
              min={1}
              max={200}
              step={1}
              value={early.patience}
              onChange={(event) =>
                update({
                  early_stopping: {
                    ...early,
                    patience: Number(event.target.value),
                  },
                })
              }
            />
          </label>
          <label>
            Minimum improvement
            <input
              type="number"
              min={0}
              step="any"
              value={early.min_delta}
              onChange={(event) =>
                update({
                  early_stopping: {
                    ...early,
                    min_delta: Number(event.target.value),
                  },
                })
              }
            />
          </label>
        </>
      )}
    </div>
  );
}

function within(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

export function dataTechniquesError({
  k_means,
  overfitting,
}: NeuralDataOptions) {
  if (
    k_means &&
    (!Number.isInteger(k_means.clusters) ||
      !within(k_means.clusters, 2, 32) ||
      !Number.isInteger(k_means.max_iterations) ||
      !within(k_means.max_iterations, 1, 100))
  )
    return "K-means needs 2–32 clusters and 1–100 iterations.";
  if (
    overfitting &&
    (!within(overfitting.dropout_rate, 0, 0.9) || !within(overfitting.l2, 0, 1))
  )
    return "Dropout must be between 0 and 0.9 and L2 between 0 and 1.";
  const early = overfitting?.early_stopping;
  if (
    early &&
    (!Number.isInteger(early.patience) ||
      !within(early.patience, 1, 200) ||
      !Number.isFinite(early.min_delta) ||
      early.min_delta < 0)
  )
    return "Early stopping needs 1–200 patience epochs and a finite non-negative minimum improvement.";
  return "";
}
