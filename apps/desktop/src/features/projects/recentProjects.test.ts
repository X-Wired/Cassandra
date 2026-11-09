import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  readRecentProjects,
  rememberProject,
  renameRecentProject,
  RECENT_PROJECTS_KEY,
} from "./recentProjects";
import { useRecentProjects } from "./useRecentProjects";

beforeEach(() => {
  localStorage.clear();
});

it("restores only the three latest valid, distinct project folders", () => {
  localStorage.setItem(
    RECENT_PROJECTS_KEY,
    JSON.stringify([
      { path: "D:/one", name: "Old name", openedAt: 1 },
      { path: "d:\\ONE\\", name: "Latest name", openedAt: 5 },
      { path: "D:/two", name: "Two", openedAt: 4 },
      { path: "D:/three", name: "Three", openedAt: 3 },
      { path: "D:/four", name: "Four", openedAt: 2 },
      { path: "relative", name: "Invalid", openedAt: 6 },
      { path: "D:/broken", name: "Invalid date", openedAt: 1e100 },
      null,
    ]),
  );
  expect(readRecentProjects().map((project) => project.name)).toEqual([
    "Latest name",
    "Two",
    "Three",
  ]);
  localStorage.setItem(RECENT_PROJECTS_KEY, "invalid JSON");
  expect(readRecentProjects()).toEqual([]);
});

it("moves successful opens to the front, deduplicates Windows paths and updates names without reordering", () => {
  let projects = rememberProject([], "D:/one", "One", 1);
  projects = rememberProject(projects, "D:/two", "Two", 2);
  projects = rememberProject(projects, "D:/three", "Three", 3);
  projects = rememberProject(projects, "\\\\?\\d:\\ONE\\", "One reopened", 4);
  expect(projects.map((project) => project.name)).toEqual([
    "One reopened",
    "Three",
    "Two",
  ]);
  const renamed = renameRecentProject(projects, "D:/three", "Renamed");
  expect(renamed[1]).toEqual({
    path: "D:/three",
    name: "Renamed",
    openedAt: 3,
  });
  expect(renameRecentProject(renamed, "D:/three", "Renamed")).toBe(renamed);
});

it("reports storage failures without preventing a project from opening", () => {
  const onError = vi.fn();
  const { result } = renderHook(() => useRecentProjects(onError));
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new Error("Storage full");
    });
  try {
    act(() => result.current.remember("D:/project", "Project"));
    expect(result.current.projects[0].path).toBe("D:/project");
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("Recent projects could not be saved"),
      }),
    );
  } finally {
    write.mockRestore();
  }
});
