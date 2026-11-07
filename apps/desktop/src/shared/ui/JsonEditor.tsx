import { PagedTextEditor } from "./PagedTextEditor";
import { useEffect, useState } from "react";
import { errorMessage } from "../native/decode";
export function JsonEditor<T>({
  value,
  onApply,
  validate,
  label = "Advanced JSON",
}: {
  value: T;
  onApply: (value: T) => void;
  validate: (v: unknown) => v is T;
  label?: string;
}) {
  const [draft, setDraft] = useState(() => JSON.stringify(value, null, 2)),
    [error, setError] = useState("");
  useEffect(() => {
    setDraft(JSON.stringify(value, null, 2));
    setError("");
  }, [value]);
  const apply = () => {
    try {
      const parsed: unknown = JSON.parse(draft);
      if (!validate(parsed))
        throw new Error(
          "The configuration has invalid fields or operation parameters.",
        );
      onApply(parsed);
      setError("");
    } catch (error) {
      setError(errorMessage(error));
    }
  };
  return (
    <div className="json-editor">
      <strong>{label}</strong>
      <PagedTextEditor
        value={draft}
        label={label}
        onChange={(text) => {
          setDraft(text);
          setError("");
        }}
      />
      <button className="button secondary small" onClick={apply}>
        Apply JSON
      </button>
      {draft !== JSON.stringify(value, null, 2) && (
        <small>Draft changes are applied only with Apply JSON.</small>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
