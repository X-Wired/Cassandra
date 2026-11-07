import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Notifications } from "./Notifications";
import { useNotifications } from "./useNotifications";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function Harness({ retry = () => {} }: { retry?: () => void }) {
  const { notifications, notify, dismiss } = useNotifications();
  return (
    <>
      <button
        onClick={() =>
          notify({
            type: "success",
            title: "Project saved",
            description: "Your latest project changes have been saved.",
          })
        }
      >
        Show success
      </button>
      <button
        onClick={() =>
          notify({
            type: "error",
            title: "Autosave failed",
            description: "The disk is full.",
            action: { label: "Retry save", onClick: retry },
          })
        }
      >
        Show error
      </button>
      <Notifications items={notifications} onDismiss={dismiss} />
    </>
  );
}

it("renders titled notifications outside the workspace without moving keyboard focus", () => {
  const { container } = render(<Harness />);
  const trigger = screen.getByRole("button", { name: "Show success" });
  trigger.focus();
  fireEvent.click(trigger);
  const toast = screen.getByRole("status", { name: "Project saved" });
  expect(
    within(toast).getByText("Your latest project changes have been saved."),
  ).toBeTruthy();
  expect(container.contains(toast)).toBe(false);
  expect(document.activeElement).toBe(trigger);
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.queryByRole("status", { name: "Project saved" })).toBeNull();
});

it("pauses expiration during hover, keyboard focus and inactive windows", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Show success" }));
  const toast = screen.getByRole("status", { name: "Project saved" });
  act(() => vi.advanceTimersByTime(2000));
  fireEvent.mouseEnter(toast);
  act(() => vi.advanceTimersByTime(20000));
  expect(screen.getByRole("status", { name: "Project saved" })).toBeTruthy();
  fireEvent.mouseLeave(toast);
  const close = within(toast).getByRole("button", {
    name: "Dismiss Project saved",
  });
  fireEvent.focus(close);
  act(() => vi.advanceTimersByTime(20000));
  fireEvent.blur(close, { relatedTarget: document.body });
  fireEvent.blur(window);
  act(() => vi.advanceTimersByTime(20000));
  fireEvent.focus(window);
  act(() => vi.advanceTimersByTime(2999));
  expect(screen.getByRole("status", { name: "Project saved" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole("status", { name: "Project saved" })).toBeNull();
});

it("keeps actionable errors until dismissal and only closes the selected notification", () => {
  const retry = vi.fn();
  render(<Harness retry={retry} />);
  fireEvent.click(screen.getByRole("button", { name: "Show success" }));
  fireEvent.click(screen.getByRole("button", { name: "Show error" }));
  act(() => vi.advanceTimersByTime(60000));
  const error = screen.getByRole("alert", { name: "Autosave failed" });
  fireEvent.click(within(error).getByRole("button", { name: "Retry save" }));
  expect(retry).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Show success" }));
  fireEvent.click(
    within(error).getByRole("button", { name: "Dismiss Autosave failed" }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("status", { name: "Project saved" })).toBeTruthy();
});

it("bounds bursts, deduplicates repeated errors and preserves the autosave retry action", () => {
  const { result } = renderHook(useNotifications);
  act(() => {
    for (let i = 0; i < 5; i++)
      result.current.notify({
        type: "info",
        title: `Event ${i}`,
        description: `Description ${i}`,
      });
  });
  expect(result.current.notifications.map((item) => item.title)).toEqual([
    "Event 2",
    "Event 3",
    "Event 4",
  ]);
  const retry = vi.fn();
  act(() => {
    result.current.notify({
      type: "error",
      title: "Action failed",
      description: "The disk is full.",
    });
    result.current.notify({
      type: "error",
      key: "autosave",
      title: "Autosave failed",
      description: "The disk is full.",
      action: { label: "Retry save", onClick: retry },
    });
    result.current.notify({
      type: "error",
      title: "Action failed",
      description: "The disk is full.",
    });
  });
  const errors = result.current.notifications.filter(
    (item) => item.type === "error",
  );
  expect(errors).toHaveLength(1);
  expect(errors[0].title).toBe("Autosave failed");
  expect(errors[0].action?.onClick).toBe(retry);
  act(() => {
    for (let i = 0; i < 5; i++)
      result.current.notify({
        type: "info",
        title: `Later ${i}`,
        description: `Later description ${i}`,
      });
  });
  expect(
    result.current.notifications.find((item) => item.key === "autosave")?.action
      ?.onClick,
  ).toBe(retry);
  expect(result.current.notifications).toHaveLength(3);
  act(() => result.current.dismiss("autosave"));
  expect(
    result.current.notifications.every((item) => item.type !== "error"),
  ).toBe(true);
  act(() => result.current.clear());
  expect(result.current.notifications).toEqual([]);
  act(() => {
    result.current.notify({
      type: "info",
      key: "workflow-query",
      title: "Workflow queued",
      description: "Preflight complete.",
    });
    result.current.notify({
      type: "success",
      key: "workflow-query",
      title: "Workflow completed",
      description: "The query is ready.",
    });
  });
  expect(result.current.notifications).toHaveLength(1);
  expect(result.current.notifications[0].title).toBe("Workflow completed");
});
