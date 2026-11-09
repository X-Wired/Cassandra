import { useCallback, useRef, useState } from "react";
import { errorMessage } from "../../shared/native/decode";
import {
  readRecentProjects,
  rememberProject,
  renameRecentProject,
  RECENT_PROJECTS_KEY,
  type RecentProject,
} from "./recentProjects";

export function useRecentProjects(onError: (error: unknown) => void) {
  const [projects, setProjects] = useState(readRecentProjects);
  const current = useRef(projects),
    errors = useRef(onError);
  errors.current = onError;
  const commit = useCallback((next: RecentProject[]) => {
    if (next === current.current) return;
    current.current = next;
    setProjects(next);
    try {
      localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(next));
    } catch (error) {
      errors.current(
        new Error(`Recent projects could not be saved: ${errorMessage(error)}`),
      );
    }
  }, []);
  const remember = useCallback(
    (path: string, name: string) =>
      commit(rememberProject(current.current, path, name)),
    [commit],
  );
  const rename = useCallback(
    (path: string, name: string) =>
      commit(renameRecentProject(current.current, path, name)),
    [commit],
  );
  return { projects, remember, rename };
}
