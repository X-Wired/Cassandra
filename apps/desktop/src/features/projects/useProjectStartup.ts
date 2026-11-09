import { useCallback, useEffect, useRef, useState } from "react";
import { native } from "../../shared/native/commands";
import { errorMessage } from "../../shared/native/decode";
import type { OpenProject } from "../../shared/native/types";

/** One project read per startup, including React StrictMode effect replays. */
export function useProjectStartup(
  path: string,
  onOpen: (path: string, loaded: OpenProject) => void,
  onError: (error: unknown) => void,
) {
  const [settledPath, setSettledPath] = useState<string | null>(null);
  const opening = !!path && settledPath !== path;
  const pending = useRef(opening);
  pending.current = opening;
  const callbacks = useRef({ onOpen, onError });
  callbacks.current = { onOpen, onError };
  const request = useRef<{ path: string; result: Promise<OpenProject> } | null>(
    null,
  );
  const completed = useRef<string | null>(null);
  useEffect(() => {
    if (!path || completed.current === path) return;
    let active = true;
    if (request.current?.path !== path)
      request.current = {
        path,
        result: Promise.resolve().then(() => native.openProject(path)),
      };
    const result = request.current.result;
    void (async () => {
      try {
        const loaded = await result;
        if (!active || completed.current === path) return;
        callbacks.current.onOpen(path, loaded);
        completed.current = path;
      } catch (error) {
        if (active && completed.current !== path) {
          completed.current = path;
          callbacks.current.onError(
            new Error(
              `Could not reopen recent project ${path}: ${errorMessage(error)}`,
            ),
          );
        }
      } finally {
        if (active) setSettledPath(path);
      }
    })();
    return () => {
      active = false;
    };
  }, [path]);
  const skip = useCallback(() => {
    completed.current = path;
    pending.current = false;
    setSettledPath(path);
  }, [path]);
  return { opening, pending, skip };
}
