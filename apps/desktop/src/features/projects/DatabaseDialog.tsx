import { useEffect, useRef, useState } from "react";
import { ChevronRight, Database, FolderOpen } from "lucide-react";
import { chooseFile, native } from "../../shared/native/commands";
import {
  errorMessage,
  isDatabaseDiscovery,
  isDatabaseImport,
  isDatabaseRefresh,
} from "../../shared/native/decode";
import type {
  CatalogEntry,
  DatabaseConnection,
  DatabaseDiscovery,
  DatabaseImport,
  DatabaseRefresh,
  DatabaseTable,
} from "../../shared/native/types";
import "./DatabaseDialog.css";

export type ProjectJob = <T>(
  kind: string,
  start: () => Promise<string>,
  guard: (value: unknown) => value is T,
  onStarted?: (id: string) => void,
) => Promise<T>;

const label = (table: DatabaseTable) =>
  [table.database, table.schema, table.table].join(" / ");
const tableKey = (table: DatabaseTable) =>
  JSON.stringify([table.database, table.schema, table.table]);

export function DatabaseDialog({
  path,
  source,
  mode = "import",
  run,
  cancel,
  onImport,
  onQuickAdd,
  onRefresh,
  onClose,
}: {
  path: string;
  source: CatalogEntry | null;
  mode?: "import" | "quick";
  run: ProjectJob;
  cancel: (id: string) => Promise<void>;
  onImport: (result: DatabaseImport) => void;
  onQuickAdd?: (result: DatabaseImport) => void;
  onRefresh: (result: DatabaseRefresh) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const [engine, setEngine] =
    useState<DatabaseConnection["engine"]>("postgres");
  const [host, setHost] = useState("localhost");
  const [port, setPort] = useState("5432");
  const [initialDatabase, setInitialDatabase] = useState("postgres");
  const [user, setUser] = useState("");
  const [tls, setTls] = useState(true);
  const [caPath, setCaPath] = useState<string | null>(null);
  const [sqlitePath, setSqlitePath] = useState("");
  const [connection, setConnection] = useState<DatabaseConnection | null>(null);
  const [discovery, setDiscovery] = useState<DatabaseDiscovery | null>(null);
  const [databases, setDatabases] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const [connected, setConnected] = useState(false);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const refresh = source?.database;
  const postgres = refresh
    ? refresh.connection.engine === "postgres"
    : engine === "postgres";
  const tables = discovery?.tables ?? [];
  const choosePassword = () => {
    const value = secret.current?.value || null;
    if (secret.current) secret.current.value = "";
    return value;
  };

  useEffect(() => {
    const element = dialog.current;
    const focus = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (focus instanceof HTMLElement) focus.focus();
    };
  }, []);

  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
      setJob("");
      setCancelling(false);
    }
  };

  const discover = (
    config: DatabaseConnection,
    chosen: string[],
    password: string | null,
  ) =>
    perform(async () => {
      const result = await run(
        "database_discovery",
        () => native.discoverDatabases(path, config, chosen, password),
        isDatabaseDiscovery,
        setJob,
      );
      setConnection(config);
      setDiscovery((previous) =>
        chosen.length && previous
          ? { ...result, databases: previous.databases }
          : result,
      );
      setSelected(new Set(result.tables.map(tableKey)));
      setFilter("");
      setPage(0);
      if (!chosen.length) {
        setDatabases(
          result.databases.includes(initialDatabase)
            ? [initialDatabase]
            : result.databases.slice(0, 1),
        );
      }
      if (
        (chosen.length || config.engine === "sqlite") &&
        !result.tables.length
      ) {
        setMessage("No readable user tables were found.");
      }
    });

  const filtered = tables.filter((table) =>
    label(table).toLowerCase().includes(filter.toLowerCase()),
  );
  const toggleTable = (table: DatabaseTable, checked: boolean) => {
    const key = tableKey(table);
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  return (
    <dialog
      ref={dialog}
      className="project-database-dialog"
      aria-labelledby="database-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="database-dialog-heading">
        <Database size={17} aria-hidden="true" />
        <div>
          <h2 id="database-dialog-title">
            {refresh
              ? "Refresh database table"
              : mode === "quick"
                ? "Add quick SQL sources"
                : "Add database"}
          </h2>
          {refresh && <p>{label(refresh.table)}</p>}
        </div>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (source && refresh) {
            const password = choosePassword();
            void perform(async () => {
              const result = await run(
                "database_refresh",
                () =>
                  native.refreshDatabase(path, source.id, password, remember),
                isDatabaseRefresh,
                setJob,
              );
              onRefresh(result);
            });
          } else if (!connection) {
            const config: DatabaseConnection = postgres
              ? {
                  engine: "postgres",
                  host,
                  port: Number(port),
                  initial_database: initialDatabase,
                  user,
                  tls,
                  ca_path: tls ? caPath : null,
                }
              : { engine: "sqlite", path: sqlitePath };
            void discover(config, [], choosePassword());
          }
        }}
      >
        <div
          className="database-dialog-body"
          hidden={!!refresh && !postgres && !error && !message && !busy}
        >
          <fieldset disabled={busy}>
            {!refresh && !connection && (
              <>
                <div className="database-endpoint">
                  <label>
                    Engine
                    <select
                      value={engine}
                      onChange={(event) =>
                        setEngine(
                          event.target.value === "sqlite"
                            ? "sqlite"
                            : "postgres",
                        )
                      }
                    >
                      <option value="postgres">PostgreSQL</option>
                      <option value="sqlite">SQLite</option>
                    </select>
                  </label>
                  {postgres ? (
                    <>
                      <label>
                        Host or IP
                        <input
                          value={host}
                          required
                          onChange={(event) => setHost(event.target.value)}
                        />
                      </label>
                      <label>
                        Port
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          required
                          value={port}
                          onChange={(event) => setPort(event.target.value)}
                        />
                      </label>
                    </>
                  ) : (
                    <div className="database-file">
                      <span>Database file</span>
                      <button
                        type="button"
                        className="path-select"
                        aria-label={
                          sqlitePath
                            ? "Change SQLite file"
                            : "Choose SQLite file"
                        }
                        title={sqlitePath || undefined}
                        onClick={() =>
                          void chooseFile("Choose SQLite database")
                            .then((file) => {
                              if (file) setSqlitePath(file);
                            })
                            .catch((error) => setError(errorMessage(error)))
                        }
                      >
                        <FolderOpen size={14} aria-hidden="true" />
                        <span>{sqlitePath || "Choose SQLite file"}</span>
                        <ChevronRight size={13} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
                {postgres && (
                  <>
                    <div className="database-credentials">
                      <label>
                        Initial database
                        <input
                          value={initialDatabase}
                          required
                          onChange={(event) =>
                            setInitialDatabase(event.target.value)
                          }
                        />
                      </label>
                      <label>
                        Username
                        <input
                          value={user}
                          required
                          onChange={(event) => setUser(event.target.value)}
                        />
                      </label>
                      <label>
                        Password
                        <input
                          ref={secret}
                          type="password"
                          autoComplete="off"
                        />
                      </label>
                    </div>
                    <div className="database-tls">
                      <label className="database-check">
                        <input
                          type="checkbox"
                          checked={tls}
                          onChange={(event) => setTls(event.target.checked)}
                        />{" "}
                        Require verified TLS
                      </label>
                      {tls && (
                        <div className="database-inline-actions">
                          <button
                            type="button"
                            className="button secondary small"
                            title={caPath ?? undefined}
                            onClick={() =>
                              void chooseFile("Select private CA certificate", [
                                "pem",
                                "crt",
                              ])
                                .then((file) => {
                                  if (file) setCaPath(file);
                                })
                                .catch((error) => setError(errorMessage(error)))
                            }
                          >
                            {caPath
                              ? "Change private CA"
                              : "Choose private CA (optional)"}
                          </button>
                          {caPath && (
                            <button
                              type="button"
                              className="button secondary small"
                              onClick={() => setCaPath(null)}
                            >
                              Clear private CA
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
            {postgres && refresh && (
              <label>
                Password (leave blank to use the saved credential)
                <input ref={secret} type="password" autoComplete="off" />
              </label>
            )}
            {connection && discovery && !refresh && (
              <>
                {engine === "postgres" && (
                  <section
                    className="database-list-panel"
                    aria-labelledby="database-list-label"
                  >
                    <div className="database-list-header">
                      <label id="database-list-label" htmlFor="database-list">
                        Databases
                      </label>
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={!databases.length}
                        onClick={() =>
                          void discover(connection, databases, null)
                        }
                      >
                        List tables
                      </button>
                    </div>
                    <select
                      id="database-list"
                      multiple
                      size={Math.min(
                        Math.max(discovery.databases.length, 1),
                        4,
                      )}
                      value={databases}
                      onChange={(event) => {
                        setDatabases(
                          Array.from(
                            event.target.selectedOptions,
                            (option) => option.value,
                          ),
                        );
                        setSelected(new Set());
                      }}
                    >
                      {discovery.databases.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </section>
                )}
                {tables.length > 0 && (
                  <section
                    className="database-table-panel"
                    aria-label="Database tables"
                  >
                    <div className="database-table-toolbar">
                      <label>
                        Filter tables
                        <input
                          value={filter}
                          onChange={(event) => {
                            setFilter(event.target.value);
                            setPage(0);
                          }}
                        />
                      </label>
                      <div className="database-inline-actions">
                        <button
                          type="button"
                          className="button secondary small"
                          onClick={() =>
                            setSelected(new Set(tables.map(tableKey)))
                          }
                        >
                          Select all tables
                        </button>
                        <button
                          type="button"
                          className="button secondary small"
                          onClick={() => setSelected(new Set())}
                        >
                          Clear table selection
                        </button>
                      </div>
                    </div>
                    <div className="database-table-list">
                      {filtered
                        .slice(page * 10, page * 10 + 10)
                        .map((table) => (
                          <label
                            className="database-check"
                            key={tableKey(table)}
                          >
                            <input
                              type="checkbox"
                              checked={selected.has(tableKey(table))}
                              onChange={(event) =>
                                toggleTable(table, event.target.checked)
                              }
                            />
                            <span title={label(table)}>{label(table)}</span>
                          </label>
                        ))}
                      {!filtered.length && <p>No tables match this filter.</p>}
                    </div>
                    <div className="database-table-meta">
                      <span>
                        {selected.size} of {tables.length} selected
                      </span>
                      {filtered.length > 10 && (
                        <div className="database-inline-actions">
                          <button
                            type="button"
                            className="button secondary small"
                            disabled={page === 0}
                            onClick={() => setPage(page - 1)}
                          >
                            Previous tables
                          </button>
                          <button
                            type="button"
                            className="button secondary small"
                            disabled={(page + 1) * 10 >= filtered.length}
                            onClick={() => setPage(page + 1)}
                          >
                            Next tables
                          </button>
                        </div>
                      )}
                    </div>
                  </section>
                )}
                {mode === "quick" ? (
                  <p className="database-feedback">
                    Tables are registered as references. Cassandra creates a
                    local snapshot when you first use a table.
                  </p>
                ) : (
                  <div className="database-import-mode">
                    <label>
                      Import mode
                      <select
                        value={connected ? "connected" : "copy"}
                        onChange={(event) =>
                          setConnected(event.target.value === "connected")
                        }
                      >
                        <option value="copy">Local copy</option>
                        <option value="connected">
                          Connected · manual refresh
                        </option>
                      </select>
                    </label>
                    <small>
                      {connected
                        ? "Use the local copy offline. Refresh from the database when needed."
                        : "Keep a fixed copy in this project for offline analysis."}
                    </small>
                  </div>
                )}
              </>
            )}
            {postgres && (refresh || connected || mode === "quick") && (
              <label className="database-check">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(event) => setRemember(event.target.checked)}
                />{" "}
                Remember password
              </label>
            )}
          </fieldset>
          {discovery?.warnings.length ? (
            <details className="database-feedback">
              <summary>Discovery warnings</summary>
              <ul>
                {discovery.warnings.map((warning, index) => (
                  <li key={index}>{warning}</li>
                ))}
              </ul>
            </details>
          ) : null}
          {error && (
            <p className="database-feedback" role="alert">
              {error}
            </p>
          )}
          {message && (
            <p className="database-feedback" role="status">
              {message}
            </p>
          )}
          {busy && (
            <p className="database-feedback" role="status">
              {cancelling
                ? "Waiting for cancellation…"
                : "Database operation in progress…"}
            </p>
          )}
        </div>
        <div className="database-dialog-actions">
          {busy && job && (
            <button
              type="button"
              className="button secondary"
              disabled={cancelling}
              onClick={() => {
                setCancelling(true);
                void cancel(job).catch((error) => {
                  setError(errorMessage(error));
                  setCancelling(false);
                });
              }}
            >
              Cancel operation
            </button>
          )}
          {!busy && (
            <button
              type="button"
              className="button secondary"
              onClick={onClose}
            >
              Close
            </button>
          )}
          {refresh && postgres && (
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => {
                if (!source) return;
                void perform(async () => {
                  await native.forgetDatabasePassword(path, source.id);
                  setMessage("Password removed.");
                });
              }}
            >
              Forget password
            </button>
          )}
          {refresh && (
            <button type="submit" className="button primary" disabled={busy}>
              Refresh table
            </button>
          )}
          {!refresh && !connection && (
            <button
              type="submit"
              className="button primary"
              disabled={busy || (!postgres && !sqlitePath)}
            >
              Test and browse
            </button>
          )}
          {!refresh && connection && (
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => {
                setConnection(null);
                setDiscovery(null);
                setError("");
              }}
            >
              Change connection
            </button>
          )}
          {!refresh && connection && (
            <button
              type="button"
              className="button primary"
              disabled={busy || !selected.size}
              onClick={() =>
                void perform(async () => {
                  const selectedTables = tables.filter((table) =>
                    selected.has(tableKey(table)),
                  );
                  if (mode === "quick") {
                    const result = await run(
                      "database_attach",
                      () =>
                        native.attachDatabase(
                          path,
                          connection,
                          selectedTables,
                          remember,
                        ),
                      isDatabaseImport,
                      setJob,
                    );
                    onQuickAdd?.(result);
                  } else {
                    const result = await run(
                      "database_import",
                      () =>
                        native.importDatabase(
                          path,
                          connection,
                          selectedTables,
                          connected,
                          remember,
                        ),
                      isDatabaseImport,
                      setJob,
                    );
                    onImport(result);
                  }
                })
              }
            >
              {mode === "quick" ? "Add selected sources" : "Import tables"}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}
