import { useEffect, useState } from "react";
import { native } from "../../shared/native/commands";
import { errorMessage } from "../../shared/native/decode";
import type {
  SourceMetadata,
  SourceReadOptions,
} from "../../shared/native/types";

type SourceState = { path: string; options: string } & (
  | { status: "loading" }
  | { status: "ready"; source: SourceMetadata }
  | { status: "error"; message: string }
);
export function useQualitySource(path: string, readOptions: SourceReadOptions) {
  const [state, setState] = useState<SourceState | null>(null);
  const [revision, setRevision] = useState(0);
  const { sheet, separator, parse_errors } = readOptions;
  const options = JSON.stringify([sheet, separator, parse_errors]);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let disposed = false;
    const identity = {
      path,
      options: JSON.stringify([sheet, separator, parse_errors]),
    };
    setState({ ...identity, status: "loading" });
    void native
      .inspectSource(
        path,
        { sheet, separator, parse_errors },
        controller.signal,
      )
      .then((source) => {
        // Inspection returns a bounded, self-contained preview, not an owned dataset session.
        if (!disposed) setState({ ...identity, status: "ready", source });
      })
      .catch((error) => {
        if (!disposed)
          setState({
            ...identity,
            status: "error",
            message: errorMessage(error),
          });
      });
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [path, sheet, separator, parse_errors, revision]);
  return {
    state:
      path && state?.path === path && state.options === options ? state : null,
    retry: () => setRevision((value) => value + 1),
  };
}
