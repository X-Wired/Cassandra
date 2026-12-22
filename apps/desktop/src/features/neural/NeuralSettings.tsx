import type { CatalogEntry, SourceMetadata } from "../../shared/native/types";
import {
  activations,
  engines,
  optimizers,
  tasks,
  type NeuralCapabilities,
  type NeuralEngine,
  type NeuralLayer,
  type NeuralTask,
  type NeuralTraining,
} from "../../shared/native/neural";
import { activationLabel } from "./NeuralArchitecture";

export const engineLabel = { pytorch: "PyTorch", tensorflow: "TensorFlow" };
export const taskLabel = {
  classification: "Classification",
  regression: "Regression",
};
const numeric = /^(?:U?Int(?:8|16|32|64|128)|Float(?:32|64))$/;
const category =
  /^(?:String|Boolean|U?Int(?:8|16|32|64|128)|Categorical\b.*|Enum\b.*)$/;
export const isTextType = (dtype: string) =>
  /^(?:String|Categorical\b.*|Enum\b.*)$/.test(dtype);

export function DataSettings({
  catalog,
  sourceId,
  metadata,
  task,
  target,
  predictors,
  busy,
  error,
  onSource,
  onTask,
  onTarget,
  onPredictor,
}: {
  catalog: CatalogEntry[];
  sourceId: string;
  metadata: SourceMetadata | null;
  task: NeuralTask;
  target: string;
  predictors: string[];
  busy: boolean;
  error: string;
  onSource: (id: string) => void;
  onTask: (task: NeuralTask) => void;
  onTarget: (target: string) => void;
  onPredictor: (name: string) => void;
}) {
  const columns = metadata?.columns ?? [];
  return (
    <div className="neural-settings">
      <label>
        Catalog source
        <select
          value={sourceId}
          onChange={(event) => onSource(event.target.value)}
        >
          <option value="">Choose a source</option>
          {catalog.map((source) => (
            <option key={source.id} value={source.id}>
              {source.alias}
            </option>
          ))}
        </select>
      </label>
      {catalog.length === 0 && (
        <p>Add a source to the catalog to train a network.</p>
      )}
      {busy && <p role="status">Reading source columns…</p>}
      {error && (
        <p role="alert" className="neural-error">
          {error}
        </p>
      )}
      <label>
        Task
        <select
          value={task}
          onChange={(event) => {
            const value = tasks.find((option) => option === event.target.value);
            if (value) onTask(value);
          }}
        >
          {tasks.map((option) => (
            <option key={option} value={option}>
              {taskLabel[option]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Target
        <select
          value={target}
          disabled={!columns.length}
          onChange={(event) => onTarget(event.target.value)}
        >
          <option value="">Choose a target</option>
          {columns.map(([name, dtype]) => (
            <option
              key={name}
              value={name}
              disabled={
                !(task === "regression" ? numeric : category).test(dtype)
              }
            >
              {name} · {dtype}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="neural-predictors">
        <legend>Predictors ({predictors.length})</legend>
        <p className="neural-hint">
          Text predictors are one-hot encoded over their 32 most frequent
          training values. Other values encode as zeros.
        </p>
        {columns.length > 0 && (
          <div className="neural-column-list">
            {columns.map(([name, dtype]) => {
              const selected = predictors.includes(name);
              const supported =
                numeric.test(dtype) || dtype === "Boolean" || isTextType(dtype);
              return (
                <label key={name} className="neural-column">
                  <input
                    type="checkbox"
                    checked={selected}
                    disabled={
                      !supported ||
                      name === target ||
                      (!selected && predictors.length === 128)
                    }
                    onChange={() => onPredictor(name)}
                  />
                  <span>{name}</span>
                  <small>{dtype}</small>
                </label>
              );
            })}
          </div>
        )}
      </fieldset>
    </div>
  );
}

export function NetworkSettings({
  index,
  layers,
  onEdit,
}: {
  index: number;
  layers: NeuralLayer[];
  onEdit: (layer: NeuralLayer) => void;
}) {
  const layer = layers[index];
  return (
    <div className="neural-settings">
      <label>
        Network type
        <select value="mlp" disabled>
          <option value="mlp">Dense (MLP)</option>
        </select>
      </label>
      {layer ? (
        <>
          <strong>Dense {index + 1}</strong>
          <label>
            Units
            <input
              type="number"
              value={layer.units}
              min={1}
              max={256}
              onChange={(event) =>
                onEdit({ ...layer, units: Number(event.target.value) })
              }
            />
          </label>
          <label>
            Activation
            <select
              value={layer.activation}
              onChange={(event) => {
                const activation = activations.find(
                  (option) => option === event.target.value,
                );
                if (activation) onEdit({ ...layer, activation });
              }}
            >
              {activations.map((option) => (
                <option key={option} value={option}>
                  {activationLabel[option]}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : (
        <p>
          Select a dense layer in the graph to change its units and activation.
        </p>
      )}
    </div>
  );
}

const numericSettings = [
  { key: "learning_rate", label: "Learning rate", min: 0, max: 1, step: "any" },
  { key: "epochs", label: "Epochs", min: 1, max: 200, step: 1 },
  { key: "batch_size", label: "Batch size", min: 1, max: 512, step: 1 },
  { key: "seed", label: "Seed", min: 0, max: 4294967295, step: 1 },
  {
    key: "validation_percent",
    label: "Validation (%)",
    min: 5,
    max: 40,
    step: 1,
  },
  { key: "test_percent", label: "Test (%)", min: 5, max: 40, step: 1 },
] as const;

export function TrainingSettings({
  engine,
  device,
  capabilities,
  checking,
  error,
  settings,
  onEngine,
  onDevice,
  onSettings,
  onProbe,
}: {
  engine: NeuralEngine;
  device: string;
  capabilities: NeuralCapabilities | null;
  checking: boolean;
  error: string;
  settings: NeuralTraining;
  onEngine: (engine: NeuralEngine) => void;
  onDevice: (device: string) => void;
  onSettings: (settings: NeuralTraining) => void;
  onProbe: () => void;
}) {
  return (
    <div className="neural-settings">
      <label>
        Engine
        <select
          value={engine}
          onChange={(event) => {
            const value = engines.find(
              (option) => option === event.target.value,
            );
            if (value) onEngine(value);
          }}
        >
          {engines.map((option) => (
            <option key={option} value={option}>
              {engineLabel[option]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Device
        <select
          value={device}
          onChange={(event) => onDevice(event.target.value)}
        >
          <option value="auto">Auto</option>
          <option value="cpu">CPU</option>
          {capabilities?.devices
            .filter(({ id }) => id !== "cpu")
            .map(({ id, label }) => (
              <option key={id} value={id}>
                {label} ({id})
              </option>
            ))}
          {device !== "auto" &&
            device !== "cpu" &&
            !capabilities?.devices.some(({ id }) => id === device) && (
              <option value={device}>{device} (unavailable)</option>
            )}
        </select>
      </label>
      <div className="neural-toolbar">
        <small>
          {checking
            ? "Checking devices…"
            : capabilities?.version
              ? engineLabel[engine] + " " + capabilities.version
              : ""}
        </small>
        <button
          type="button"
          className="button secondary small"
          disabled={checking}
          onClick={onProbe}
        >
          Refresh devices
        </button>
      </div>
      {error && (
        <p role="alert" className="neural-error">
          {error}
        </p>
      )}
      <label>
        Optimizer
        <select
          value={settings.optimizer}
          onChange={(event) => {
            const optimizer = optimizers.find(
              (option) => option === event.target.value,
            );
            if (optimizer) onSettings({ ...settings, optimizer });
          }}
        >
          <option value="adam">Adam</option>
          <option value="sgd">SGD</option>
        </select>
      </label>
      <div className="neural-numeric-settings">
        {numericSettings.map(({ key, label, min, max, step }) => (
          <label key={key}>
            {label}
            <input
              type="number"
              value={settings[key]}
              min={min}
              max={max}
              step={step}
              onChange={(event) =>
                onSettings({ ...settings, [key]: Number(event.target.value) })
              }
            />
          </label>
        ))}
      </div>
      <p>
        Training split{" "}
        {100 - settings.validation_percent - settings.test_percent}%
      </p>
    </div>
  );
}

export function settingsError(layers: NeuralLayer[], settings: NeuralTraining) {
  if (
    layers.some(
      ({ units }) => !Number.isInteger(units) || units < 1 || units > 256,
    )
  )
    return "Each hidden layer needs 1–256 units.";
  if (
    numericSettings.some(({ key, min, max, step }) => {
      const value = settings[key];
      return (
        !Number.isFinite(value) ||
        value < min ||
        value > max ||
        (step === 1 && !Number.isInteger(value)) ||
        (key === "learning_rate" && value === 0)
      );
    })
  )
    return "Review the training settings and their allowed ranges.";
  if (settings.validation_percent + settings.test_percent > 50)
    return "Validation and test can use at most 50% of rows together.";
  return "";
}
