import { useCallback, useEffect, useRef, useState } from "react";
import { native } from "../../shared/native/commands";
import {
  defaultReadOptions,
  type SourceMetadata,
} from "../../shared/native/types";
import { DataTable } from "../../shared/ui/DataViews";
import { errorMessage } from "../../shared/native/decode";
import { sourceAlias } from "./sourceAlias";

export function ImportSource({
  path,
  onImport,
  onClose,
  actionLabel = "Import and profile",
}: {
  path: string;
  onImport: (alias: string, metadata: SourceMetadata) => void;
  onClose: () => void;
  actionLabel?: string;
}) {
  const [options, setOptions] = useState(defaultReadOptions),
    [alias, setAlias] = useState(() => sourceAlias(path)),
    [state, setState] = useState<
      | { status: "idle" | "loading" }
      | { status: "error"; message: string }
      | { status: "ready"; metadata: SourceMetadata }
    >({ status: "idle" });
  const inspection = useRef<AbortController | null>(null);
  const generation = useRef(0),
    closeButton = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);
  const invalidate = useCallback(() => {
    generation.current++;
    inspection.current?.abort();
  }, []);
  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus();
    return () => {
      invalidate();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [invalidate]);
  const inspect = async () => {
    inspection.current?.abort();
    const controller = new AbortController();
    inspection.current = controller;
    const request = ++generation.current;
    setState({ status: "loading" });
    try {
      const metadata = await native.inspectSource(
        path,
        options,
        controller.signal,
      );
      if (request === generation.current)
        setState({ status: "ready", metadata });
    } catch (error) {
      if (request === generation.current)
        setState({ status: "error", message: errorMessage(error) });
    }
  };
  const change = (next: typeof options) => {
    invalidate();
    setOptions(next);
    setState({ status: "idle" });
  };
  const handleKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") onClose();
    if (event.key !== "Tab") return;
    const controls = panel.current?.querySelectorAll<HTMLElement>(
      "button:not(:disabled),input,select,textarea",
    );
    if (!controls?.length) return;
    const first = controls[0],
      last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  return (
    <div className="dialog-backdrop" onKeyDown={handleKeys}>
      <div
        className="dialog-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
        ref={panel}
      >
        <div className="toolbar">
          <h2 id="import-title">Inspect and import source</h2>
          <button
            className="button secondary"
            ref={closeButton}
            onClick={onClose}
          >
            Close
          </button>
        </div>
        <p>{path}</p>
        <div className="form-grid">
          <label>
            SQL table alias
            <input value={alias} onChange={(e) => setAlias(e.target.value)} />
          </label>
          <label>
            Excel sheet (empty uses first)
            <input
              list="sheet-names"
              value={options.sheet ?? ""}
              onChange={(e) =>
                change({ ...options, sheet: e.target.value || null })
              }
            />
            <datalist id="sheet-names">
              {state.status === "ready" &&
                state.metadata.sheets.map((sheet) => (
                  <option key={sheet}>{sheet}</option>
                ))}
            </datalist>
          </label>
          <label>
            CSV/TSV separator (empty uses format default)
            <input
              maxLength={1}
              value={options.separator ?? ""}
              onChange={(e) =>
                change({ ...options, separator: e.target.value || null })
              }
            />
          </label>
          <label>
            Parse errors
            <select
              value={options.parse_errors}
              onChange={(e) =>
                change({
                  ...options,
                  parse_errors:
                    e.target.value === "tolerant" ? "tolerant" : "strict",
                })
              }
            >
              <option>strict</option>
              <option>tolerant</option>
            </select>
          </label>
        </div>
        <p>
          Inspection validates the complete schema; only up to 100 preview rows
          are returned.
        </p>
        <button
          className="button secondary"
          disabled={state.status === "loading"}
          onClick={() => void inspect()}
        >
          {state.status === "loading" ? "Inspecting…" : "Inspect source"}
        </button>
        {state.status === "error" && <p role="alert">{state.message}</p>}
        {state.status === "ready" && (
          <>
            <p>
              {state.metadata.columns.length} columns ·{" "}
              {state.metadata.fingerprint.bytes.toLocaleString()} source bytes
            </p>
            <DataTable preview={state.metadata.preview} />
            <button
              className="button primary"
              disabled={!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)}
              onClick={() => onImport(alias, state.metadata)}
            >
              {actionLabel}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
