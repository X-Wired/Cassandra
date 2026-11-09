export type RecentProject = {
  path: string;
  name: string;
  openedAt: number;
};
export const RECENT_PROJECTS_KEY = "cassandra.recent-projects.v1";

function pathKey(path: string) {
  const normalized = path
    .replace(/\\/g, "/")
    .replace(/^\/\/\?\//, "")
    .replace(/\/+$/, "");
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized || "/";
}
function isRecentProject(value: unknown): value is RecentProject {
  if (typeof value !== "object" || value === null) return false;
  return (
    "path" in value &&
    typeof value.path === "string" &&
    value.path.length <= 32768 &&
    /^(?:[a-z]:[\\/]|[\\/])/i.test(value.path) &&
    "name" in value &&
    typeof value.name === "string" &&
    !!value.name.trim() &&
    "openedAt" in value &&
    typeof value.openedAt === "number" &&
    value.openedAt >= 0 &&
    Number.isFinite(new Date(value.openedAt).getTime())
  );
}
export function readRecentProjects(): RecentProject[] {
  try {
    const raw: unknown = JSON.parse(
      localStorage.getItem(RECENT_PROJECTS_KEY) ?? "null",
    );
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    return raw
      .filter(isRecentProject)
      .sort((a, b) => b.openedAt - a.openedAt)
      .filter((project) => {
        const key = pathKey(project.path);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 3);
  } catch {
    return [];
  }
}
export function rememberProject(
  current: RecentProject[],
  path: string,
  name: string,
  openedAt = Date.now(),
): RecentProject[] {
  return [
    {
      path,
      name: name.trim()
        ? name
        : path.split(/[\\/]/).filter(Boolean).pop() || "Cassandra project",
      openedAt,
    },
    ...current.filter((project) => pathKey(project.path) !== pathKey(path)),
  ].slice(0, 3);
}
export function renameRecentProject(
  current: RecentProject[],
  path: string,
  name: string,
) {
  if (
    !name.trim() ||
    !current.some(
      (project) =>
        pathKey(project.path) === pathKey(path) && project.name !== name,
    )
  )
    return current;
  return current.map((project) =>
    pathKey(project.path) === pathKey(path) ? { ...project, name } : project,
  );
}
