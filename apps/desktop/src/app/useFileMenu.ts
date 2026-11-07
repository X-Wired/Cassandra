import { useEffect, useRef, useState } from "react";
import { native } from "../shared/native/commands";
import type { FileMenuAction, FileMenuState } from "../shared/native/types";

export function useFileMenu(
  state: FileMenuState,
  onAction: (action: FileMenuAction) => void,
  onError: (error: unknown) => void,
) {
  const handlers = useRef({ onAction, onError });
  handlers.current = { onAction, onError };
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    const handleShortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey
      )
        return;
      const key = event.key.toLowerCase();
      let action: FileMenuAction | undefined;
      if (key === "n" && !event.shiftKey) action = "new_project";
      if (key === "o") action = event.shiftKey ? "open_project" : "open_file";
      if (key === "s" && !event.shiftKey) action = "save_project";
      if (key === "w" && event.shiftKey) action = "close_project";
      if (action) {
        event.preventDefault();
        handlers.current.onAction(action);
      }
    };
    window.addEventListener("keydown", handleShortcut);
    void native
      .subscribeFileMenu(
        (action) => handlers.current.onAction(action),
        (error) => handlers.current.onError(error),
      )
      .then((unlisten) => {
        if (disposed) unlisten();
        else {
          stop = unlisten;
          setReady(true);
        }
      })
      .catch((error) => handlers.current.onError(error));
    return () => {
      disposed = true;
      stop?.();
      window.removeEventListener("keydown", handleShortcut);
    };
  }, []);
  const { hasProject, hasWorkspace, busy } = state;
  useEffect(() => {
    if (ready) {
      void native
        .configureFileMenu({ hasProject, hasWorkspace, busy })
        .catch((error) => handlers.current.onError(error));
    }
  }, [ready, hasProject, hasWorkspace, busy]);
}
