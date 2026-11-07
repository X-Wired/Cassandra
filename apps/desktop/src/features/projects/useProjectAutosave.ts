import { useCallback, useEffect, useRef, useState } from "react";
import { native } from "../../shared/native/commands";
import { errorMessage } from "../../shared/native/decode";
import type { ProjectManifest } from "../../shared/native/types";

export function projectSignature(project: ProjectManifest) {
  return JSON.stringify({ ...project, history: [] });
}

export function useProjectAutosave(
  path: string,
  project: ProjectManifest | null,
  checkpoint: string,
) {
  const signature = project ? projectSignature(project) : null;
  const snapshot = useRef({ path, project, signature });
  snapshot.current = { path, project, signature };
  const saved = useRef({ path, signature });
  const previousCheckpoint = useRef(checkpoint);
  const queue = useRef(Promise.resolve());
  const mounted = useRef(false);
  const [state, setState] = useState<{
    status: "saved" | "pending" | "saving" | "error";
    error?: string;
    revision: number;
  }>({ status: "saved", revision: 0 });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // All saves, including manual saves and checkpoints, share one ordered queue.
  const save = useCallback((override?: ProjectManifest, force = false) => {
    const next = { ...snapshot.current };
    if (override) {
      next.project = override;
      next.signature = projectSignature(override);
    }
    const task = queue.current
      .catch(() => undefined)
      .then(async () => {
        if (
          !next.path ||
          !next.project ||
          (!force &&
            saved.current.path === next.path &&
            saved.current.signature === next.signature)
        )
          return;
        const isCurrent = () =>
          mounted.current && snapshot.current.path === next.path;
        if (isCurrent())
          setState((state) => ({ status: "saving", revision: state.revision }));
        try {
          await native.saveProject(next.path, next.project);
          if (isCurrent()) {
            saved.current = { path: next.path, signature: next.signature };
            setState((state) => ({
              status: "saved",
              revision: state.revision + 1,
            }));
          }
        } catch (error) {
          if (isCurrent())
            setState((state) => ({
              status: "error",
              error: errorMessage(error),
              revision: state.revision,
            }));
          throw error;
        }
      });
    queue.current = task;
    return task;
  }, []);

  useEffect(() => {
    const changedCheckpoint = previousCheckpoint.current !== checkpoint;
    previousCheckpoint.current = checkpoint;
    if (saved.current.path !== path) {
      saved.current = { path, signature };
      setState((state) => ({ status: "saved", revision: state.revision + 1 }));
      return;
    }
    if (!path || signature === saved.current.signature) {
      setState((state) =>
        state.status === "pending" || state.status === "error"
          ? { status: "saved", revision: state.revision }
          : state,
      );
      return;
    }
    setState((state) =>
      state.status === "error" ? state : { ...state, status: "pending" },
    );
    const timer = window.setTimeout(
      () => {
        void save().catch(() => undefined);
      },
      changedCheckpoint ? 0 : 800,
    );
    return () => window.clearTimeout(timer);
  }, [path, signature, checkpoint, save, state.revision]);

  useEffect(() => {
    const flush = () => {
      void save().catch(() => undefined);
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [save]);

  const drain = useCallback(() => queue.current.catch(() => undefined), []);
  return { save, drain, status: state.status, error: state.error };
}
