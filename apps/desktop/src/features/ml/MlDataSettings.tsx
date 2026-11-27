import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import type { RefObject } from "react";
import type { MlJoin } from "../../shared/native/mlTypes";
import type { CatalogEntry } from "../../shared/native/types";
import {
  columnIssue,
  predictorIssue,
  qualified,
  trainingType,
  type MlColumn,
} from "./mlSettings";

export function ColumnChoice({
  label,
  columns,
  value,
  onChange,
  emptyLabel = "No columns available",
  getIssue = columnIssue,
}: {
  label: string;
  columns: MlColumn[];
  value: string;
  onChange: (name: string) => void;
  emptyLabel?: string;
  getIssue?: (column: MlColumn) => string;
}) {
  const choices = columns.map((column) => ({
    ...column,
    issue: getIssue(column),
  }));
  const hasAvailableColumns = choices.some(({ issue }) => !issue);
  return (
    <label>
      {label}
      <select
        value={value}
        disabled={!hasAvailableColumns}
        onChange={(event) => {
          const name = event.target.value;
          if (
            !name ||
            choices.some((choice) => choice.name === name && !choice.issue)
          )
            onChange(name);
        }}
      >
        <option value="">
          {hasAvailableColumns ? "Choose a column" : emptyLabel}
        </option>
        {choices.map(({ name, label, dtype, issue }) => (
          <option
            key={name}
            value={name}
            disabled={Boolean(issue)}
            title={issue || undefined}
          >
            {label} ({dtype}){issue && " · " + issue}
          </option>
        ))}
      </select>
    </label>
  );
}

function JoinSettings({
  step,
  index,
  total,
  alias,
  columns,
  previous,
  onChange,
  onMove,
}: {
  step: MlJoin;
  index: number;
  total: number;
  alias: string;
  columns: MlColumn[];
  previous: string[];
  onChange: (step: MlJoin) => void;
  onMove: (index: number, delta: number) => void;
}) {
  const left = columns.filter((column) =>
    previous.includes(column.name.split(":")[0]),
  );
  const right = columns
    .filter(({ name }) => name.startsWith(qualified(step.source_id, "")))
    .map((column) => ({
      ...column,
      name: column.name.slice(step.source_id.length + 1),
    }));
  const setKey = (index: number, side: "left" | "right", value: string) =>
    onChange({
      ...step,
      keys: step.keys.map((key, i) =>
        i === index ? { ...key, [side]: value } : key,
      ),
    });
  const keyIssue = (
    column: MlColumn,
    index: number,
    side: "left" | "right",
  ) => {
    const issue = columnIssue(column);
    if (issue) return issue;
    if (step.keys.some((key, i) => i !== index && key[side] === column.name))
      return "Already used in another key pair.";
    const otherSide = side === "left" ? "right" : "left";
    const candidates = (side === "left" ? right : left).filter(
      (candidate) =>
        !columnIssue(candidate) &&
        !step.keys.some(
          (key, i) => i !== index && key[otherSide] === candidate.name,
        ),
    );
    const other = candidates.find(
      ({ name }) => name === step.keys[index][otherSide],
    );
    if (other && trainingType(other.dtype) !== trainingType(column.dtype))
      return "Key types must match (" + trainingType(other.dtype) + ").";
    return candidates.some(
      ({ dtype }) => trainingType(dtype) === trainingType(column.dtype),
    )
      ? ""
      : "No compatible key is available in the other source.";
  };
  return (
    <fieldset className="ml-join">
      <legend>Join {alias}</legend>
      <div className="ml-inline">
        <label>
          Join type
          <select
            value={step.how}
            onChange={(event) =>
              onChange({
                ...step,
                how: event.target.value === "inner" ? "inner" : "left",
              })
            }
          >
            <option value="left">Left</option>
            <option value="inner">Inner</option>
          </select>
        </label>
        <label>
          Cardinality
          <select
            value={step.cardinality}
            onChange={(event) => {
              const value = event.target.value;
              if (
                value === "one_to_one" ||
                value === "one_to_many" ||
                value === "many_to_one" ||
                value === "many_to_many"
              )
                onChange({ ...step, cardinality: value });
            }}
          >
            <option value="one_to_one">One to one</option>
            <option value="one_to_many">One to many</option>
            <option value="many_to_one">Many to one</option>
            <option value="many_to_many">Many to many</option>
          </select>
        </label>
        {total > 1 && (
          <div className="ml-move">
            <button
              type="button"
              className="button secondary small"
              aria-label={"Move " + alias + " earlier"}
              disabled={index === 0}
              onClick={() => onMove(index, -1)}
            >
              <ArrowUp size={14} />
            </button>
            <button
              type="button"
              className="button secondary small"
              aria-label={"Move " + alias + " later"}
              disabled={index + 1 === total}
              onClick={() => onMove(index, 1)}
            >
              <ArrowDown size={14} />
            </button>
          </div>
        )}
      </div>
      {step.keys.map((key, i) => (
        <div className="ml-inline" key={i}>
          <ColumnChoice
            label={"Left key " + (i + 1)}
            columns={left}
            value={key.left}
            onChange={(value) => setKey(i, "left", value)}
            getIssue={(column) => keyIssue(column, i, "left")}
          />
          <ColumnChoice
            label={"Right key " + (i + 1)}
            columns={right}
            value={key.right}
            onChange={(value) => setKey(i, "right", value)}
            getIssue={(column) => keyIssue(column, i, "right")}
          />
          {step.keys.length > 1 && (
            <button
              type="button"
              className="button secondary small"
              aria-label={"Remove key pair " + (i + 1)}
              onClick={() =>
                onChange({
                  ...step,
                  keys: step.keys.filter((_, index) => index !== i),
                })
              }
            >
              <X size={14} />
            </button>
          )}
        </div>
      ))}
      <button
        type="button"
        className="button secondary small"
        disabled={step.keys.length >= 16}
        onClick={() =>
          onChange({ ...step, keys: [...step.keys, { left: "", right: "" }] })
        }
      >
        <Plus size={13} /> Add key pair
      </button>
    </fieldset>
  );
}

export function MlDataSettings({
  catalog,
  sources,
  sourceStates,
  onSelect,
  mode,
  onMode,
  base,
  onBase,
  joins,
  onJoin,
  onMove,
  columns,
  predictors,
  onPredictors,
  excluded,
  inspecting,
  issue,
  emptyColumnsMessage,
  sourceSelectionRef,
}: {
  catalog: CatalogEntry[];
  sources: CatalogEntry[];
  sourceStates: Record<string, string>;
  onSelect: (ids: string[]) => void;
  mode: "append" | "join";
  onMode: (mode: "append" | "join") => void;
  base: string;
  onBase: (id: string) => void;
  joins: MlJoin[];
  onJoin: (step: MlJoin) => void;
  onMove: (index: number, delta: number) => void;
  columns: MlColumn[];
  predictors: string[];
  onPredictors: (columns: string[]) => void;
  excluded: { target: string; evaluation: string };
  inspecting: boolean;
  issue: string;
  emptyColumnsMessage: string;
  sourceSelectionRef: RefObject<HTMLFieldSetElement>;
}) {
  const [ids, aliases] = [
    sources.map(({ id }) => id),
    new Map(sources.map(({ id, alias }) => [id, alias])),
  ];
  const availableSources = catalog.filter(
    ({ id }) => !["changed", "missing"].includes(sourceStates[id]),
  );
  const allSourcesSelected =
    availableSources.length > 0 &&
    availableSources.every(({ id }) => ids.includes(id));
  return (
    <div className="ml-settings">
      <fieldset ref={sourceSelectionRef} tabIndex={-1}>
        <legend>Catalog sources</legend>
        {catalog.length ? (
          <>
            <button
              type="button"
              className="button secondary small"
              disabled={!availableSources.length && !ids.length}
              onClick={() =>
                onSelect(
                  allSourcesSelected
                    ? []
                    : availableSources.map(({ id }) => id),
                )
              }
            >
              {allSourcesSelected
                ? "Clear source selection"
                : "Select all sources"}
            </button>
            <div className="ml-checklist">
              {catalog.map(({ id, alias }) => (
                <label className="ml-check" key={id}>
                  <input
                    type="checkbox"
                    checked={ids.includes(id)}
                    disabled={
                      !ids.includes(id) &&
                      ["changed", "missing"].includes(sourceStates[id])
                    }
                    title={
                      ["changed", "missing"].includes(sourceStates[id])
                        ? "Refresh or locate this source in Overview."
                        : undefined
                    }
                    onChange={(event) =>
                      onSelect(
                        event.target.checked
                          ? [...ids, id]
                          : ids.filter((value) => value !== id),
                      )
                    }
                  />
                  <span>
                    {alias}
                    {["changed", "missing"].includes(sourceStates[id]) &&
                      " (" + sourceStates[id] + ")"}
                  </span>
                </label>
              ))}
            </div>
          </>
        ) : (
          <p className="ml-muted">
            Open or import a dataset to add a catalog source.
          </p>
        )}
      </fieldset>
      {sources.length > 1 && (
        <label>
          Combine sources
          <select
            value={mode}
            onChange={(event) =>
              onMode(event.target.value === "join" ? "join" : "append")
            }
          >
            <option value="append">Append rows</option>
            <option value="join">Join by keys</option>
          </select>
        </label>
      )}
      {inspecting && (
        <p className="ml-muted" role="status">
          Inspecting columns…
        </p>
      )}
      {issue && (
        <p className="ml-error" role="alert">
          {issue}
        </p>
      )}
      {mode === "join" && (
        <>
          <label>
            Base source
            <select
              value={base}
              onChange={(event) => onBase(event.target.value)}
            >
              {sources.map(({ id, alias }) => (
                <option key={id} value={id}>
                  {alias}
                </option>
              ))}
            </select>
          </label>
          {joins.map((step, index) => (
            <JoinSettings
              key={step.source_id}
              step={step}
              index={index}
              total={joins.length}
              alias={aliases.get(step.source_id) ?? step.source_id}
              columns={columns}
              previous={[
                base,
                ...joins.slice(0, index).map(({ source_id }) => source_id),
              ]}
              onChange={onJoin}
              onMove={onMove}
            />
          ))}
        </>
      )}
      {sources.length > 1 && mode === "append" && (
        <p className="ml-muted">
          Append uses columns with compatible types in every selected source.
        </p>
      )}
      {columns.length > 0 && (
        <fieldset>
          <legend>Predictors · {predictors.length}</legend>
          <div className="ml-checklist">
            {columns.map((column) => {
              const { name, label } = column;
              const issue =
                predictorIssue(column) ||
                (name === excluded.target
                  ? "Used as the target."
                  : name === excluded.evaluation
                    ? "Used for the evaluation split."
                    : "");
              return (
                <label
                  className="ml-check"
                  key={name}
                  title={issue || undefined}
                >
                  <input
                    type="checkbox"
                    checked={predictors.includes(name)}
                    disabled={Boolean(issue)}
                    onChange={(event) =>
                      onPredictors(
                        event.target.checked
                          ? [...predictors, name]
                          : predictors.filter((value) => value !== name),
                      )
                    }
                  />
                  <span>
                    {label}
                    {issue && (
                      <small className="ml-choice-reason">{issue}</small>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      {sources.length > 0 &&
        columns.every(({ unavailableReason }) => Boolean(unavailableReason)) &&
        !inspecting &&
        !issue && <p className="ml-muted">{emptyColumnsMessage}</p>}
    </div>
  );
}
