import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { native } from "../../shared/native/commands";
import { deferred, makeProject } from "../../test/fixtures";
import { useProjectAutosave } from "./useProjectAutosave";

vi.mock("../../shared/native/commands", () => ({
  native: { saveProject: vi.fn() },
}));
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(native.saveProject).mockReset().mockResolvedValue();
});
afterEach(() => {
  vi.useRealTimers();
});

it("debounces editing, saves at navigation and focus checkpoints, and skips unchanged projects", async () => {
  const project = makeProject();
  const { result, rerender } = renderHook(
    ({ value, page }) => useProjectAutosave("D:/project", value, page),
    {
      initialProps: { value: project, page: "SQL Lab" },
    },
  );
  expect(native.saveProject).not.toHaveBeenCalled();
  const edited = { ...project, name: "Latest" };
  rerender({ value: edited, page: "SQL Lab" });
  await act(() => vi.advanceTimersByTimeAsync(799));
  expect(native.saveProject).not.toHaveBeenCalled();
  rerender({ value: edited, page: "Overview" });
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(native.saveProject).toHaveBeenLastCalledWith("D:/project", edited);
  rerender({ value: { ...edited, name: "Blur saved" }, page: "Overview" });
  await act(async () => {
    window.dispatchEvent(new Event("blur"));
  });
  expect(native.saveProject).toHaveBeenCalledTimes(2);
  await act(() => result.current.save());
  expect(native.saveProject).toHaveBeenCalledTimes(2);
});

it("serializes concurrent saves and keeps edits made during an in-flight save", async () => {
  const first = deferred<void>();
  vi.mocked(native.saveProject).mockImplementationOnce(() => first.promise);
  const project = makeProject();
  const { result, rerender } = renderHook(
    ({ value }) => useProjectAutosave("D:/project", value, "edit"),
    {
      initialProps: { value: project },
    },
  );
  rerender({ value: { ...project, name: "First" } });
  await act(() => vi.advanceTimersByTimeAsync(800));
  rerender({ value: { ...project, name: "Second" } });
  let saving!: Promise<void>;
  act(() => {
    saving = result.current.save();
  });
  expect(native.saveProject).toHaveBeenCalledTimes(1);
  await act(async () => {
    first.resolve();
    await saving;
  });
  expect(native.saveProject).toHaveBeenCalledTimes(2);
  expect(native.saveProject).toHaveBeenLastCalledWith(
    "D:/project",
    expect.objectContaining({ name: "Second" }),
  );
  expect(result.current.status).toBe("saved");
});

it("cancels a pending save and clears its status when edits are reverted", async () => {
  const project = makeProject();
  const { result, rerender } = renderHook(
    ({ value }) => useProjectAutosave("D:/project", value, "edit"),
    {
      initialProps: { value: project },
    },
  );
  rerender({ value: { ...project, name: "Temporary" } });
  expect(result.current.status).toBe("pending");
  rerender({ value: project });
  await act(() => vi.advanceTimersByTimeAsync(800));
  expect(native.saveProject).not.toHaveBeenCalled();
  expect(result.current.status).toBe("saved");
});

it("retains failed edits for retry without confusing a different project's save state", async () => {
  vi.mocked(native.saveProject).mockRejectedValueOnce(
    new Error("Disk unavailable"),
  );
  const project = makeProject();
  const { result, rerender } = renderHook(
    ({ path, value }) => useProjectAutosave(path, value, "edit"),
    {
      initialProps: { path: "D:/first", value: project },
    },
  );
  rerender({ path: "D:/first", value: { ...project, name: "Unsaved" } });
  await act(() => vi.advanceTimersByTimeAsync(800));
  expect(result.current.status).toBe("error");
  expect(result.current.error).toBe("Disk unavailable");
  await act(() => result.current.save());
  expect(result.current.status).toBe("saved");
  rerender({ path: "D:/second", value: project });
  await act(() => vi.advanceTimersByTimeAsync(800));
  expect(native.saveProject).toHaveBeenCalledTimes(2);
});
