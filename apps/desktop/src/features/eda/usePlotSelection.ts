import { useRef, useState } from "react";
import { native } from "../../shared/native/commands";
import { decode, errorMessage, isProfile } from "../../shared/native/decode";
import {
  defaultReadOptions,
  type CatalogEntry,
  type DatasetProfile,
  type DatasetSelection,
} from "../../shared/native/types";
import { usePreviewSession } from "../../shared/native/usePreviewSession";
import type { useJobs } from "../../shared/jobs/useJobs";

export function selectionSource(profile: DatasetProfile): CatalogEntry {
  return {
    id: profile.dataset_id,
    alias: "Current selection",
    path: profile.path,
    read_options: defaultReadOptions(),
    fingerprint: null,
  };
}

export function usePlotSelection(
  run: ReturnType<typeof useJobs>["run"],
  supersede: (owner: string) => void,
  onError: (error: unknown) => void,
) {
  const session = usePreviewSession(onError);
  const generation = useRef(0);
  const [state, setState] = useState<
    | { status: "idle" }
    | { status: "loading"; key: string }
    | { status: "ready"; key: string; profile: DatasetProfile }
    | { status: "error"; key: string; message: string }
  >({ status: "idle" });
  const clear = () => {
    generation.current++;
    supersede("plot_selection");
    session.clear();
    setState({ status: "idle" });
  };
  const prepare = (
    selection: DatasetSelection,
    onReady: (profile: DatasetProfile, source: CatalogEntry) => void,
  ) => {
    const key = JSON.stringify(selection);
    if (state.status === "ready" && state.key === key) {
      onReady(state.profile, selectionSource(state.profile));
      return;
    }
    const version = ++generation.current;
    setState({ status: "loading", key });
    void run(
      "plot_selection",
      () => native.openSelection(selection),
      (job) => {
        try {
          if (job.status !== "succeeded")
            throw new Error(
              job.error?.message ??
                job.message ??
                "Selection preparation was cancelled",
            );
          const profile = decode(job.result, isProfile, "plot selection");
          session.adopt(profile.preview);
          setState({ status: "ready", key, profile });
          onReady(profile, selectionSource(profile));
        } catch (error) {
          setState({ status: "error", key, message: errorMessage(error) });
          onError(error);
        }
      },
    ).catch((error: unknown) => {
      if (version !== generation.current) return;
      setState({ status: "error", key, message: errorMessage(error) });
      onError(error);
    });
  };
  return { state, prepare, clear };
}
