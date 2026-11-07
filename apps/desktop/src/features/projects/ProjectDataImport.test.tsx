import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { native } from "../../shared/native/commands";
import { deferred } from "../../test/fixtures";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { ProjectDataImport } from "./ProjectDataImport";

vi.mock("../../shared/native/commands", () => ({
  native: { subscribeFileDrop: vi.fn() },
}));
beforeEach(() => {
  vi.mocked(native.subscribeFileDrop).mockReset().mockResolvedValue(vi.fn());
});

it("accepts native file and folder drops only inside the visible, enabled area at the current display scale", async () => {
  const onDrop = vi.fn(),
    onAddFiles = vi.fn(),
    onAddFolder = vi.fn();
  const props = {
    busy: false,
    onDrop,
    onAddFiles,
    onAddFolder,
    onError: vi.fn(),
  };
  const { rerender } = render(<ProjectDataImport {...props} />);
  const area = screen.getByRole("region", { name: "Project data" });
  vi.spyOn(area, "getBoundingClientRect").mockReturnValue({
    left: 10,
    right: 210,
    top: 10,
    bottom: 210,
    width: 200,
    height: 200,
    x: 10,
    y: 10,
    toJSON: () => ({}),
  });
  vi.stubGlobal("devicePixelRatio", 2);
  const emit = vi.mocked(native.subscribeFileDrop).mock.calls[0][0];
  act(() => emit({ type: "over", position: new PhysicalPosition(100, 100) }));
  expect(screen.getByText("Drop to add these datasets")).toBeTruthy();
  act(() =>
    emit({
      type: "drop",
      position: new PhysicalPosition(100, 100),
      paths: ["D:/data.csv", "D:/folder"],
    }),
  );
  expect(onDrop).toHaveBeenCalledWith(["D:/data.csv", "D:/folder"]);
  act(() =>
    emit({
      type: "drop",
      position: new PhysicalPosition(800, 100),
      paths: ["D:/outside.csv"],
    }),
  );
  rerender(<ProjectDataImport {...props} busy />);
  act(() =>
    emit({
      type: "drop",
      position: new PhysicalPosition(100, 100),
      paths: ["D:/busy.csv"],
    }),
  );
  expect(onDrop).toHaveBeenCalledTimes(1);
  rerender(<ProjectDataImport {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
  fireEvent.click(screen.getByRole("button", { name: "Add folder" }));
  expect(onAddFiles).toHaveBeenCalledOnce();
  expect(onAddFolder).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});

it("releases a native subscription that finishes registering after unmount", async () => {
  const subscription = deferred<() => void>(),
    stop = vi.fn();
  vi.mocked(native.subscribeFileDrop).mockReturnValue(subscription.promise);
  const { unmount } = render(
    <ProjectDataImport
      busy={false}
      onDrop={vi.fn()}
      onAddFiles={vi.fn()}
      onAddFolder={vi.fn()}
      onError={vi.fn()}
    />,
  );
  unmount();
  await act(async () => {
    subscription.resolve(stop);
  });
  expect(stop).toHaveBeenCalledOnce();
});

it("ignores drops covered by the run details dialog", () => {
  const onDrop = vi.fn();
  render(
    <ProjectDataImport
      compact
      busy={false}
      onDrop={onDrop}
      onAddFiles={vi.fn()}
      onAddFolder={vi.fn()}
      onError={vi.fn()}
    />,
  );
  const area = screen.getByRole("region", { name: "Project data" });
  vi.spyOn(area, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 200,
    bottom: 200,
    width: 200,
    height: 200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  const original = Object.getOwnPropertyDescriptor(
    document,
    "elementFromPoint",
  );
  const hitTest = vi.fn().mockReturnValue(document.body);
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: hitTest,
  });
  try {
    const emit = vi.mocked(native.subscribeFileDrop).mock.calls[0][0];
    const event = {
      type: "drop" as const,
      position: new PhysicalPosition(50, 50),
      paths: ["D:/data.csv"],
    };
    act(() => emit(event));
    expect(onDrop).not.toHaveBeenCalled();
    hitTest.mockReturnValue(area);
    act(() => emit(event));
    expect(onDrop).toHaveBeenCalledWith(event.paths);
  } finally {
    if (original) Object.defineProperty(document, "elementFromPoint", original);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});
