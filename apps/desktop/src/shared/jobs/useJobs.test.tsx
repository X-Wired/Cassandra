import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { native } from "../native/commands";
import { mergeJob, useJobs } from "./useJobs";
import { deferred, makeJob } from "../../test/fixtures";
import type { JobUpdate } from "../native/types";
vi.mock("../native/commands", () => ({
  native: {
    subscribe: vi.fn(),
    close: vi.fn(),
    getJob: vi.fn(),
    cancel: vi.fn(),
  },
}));
let emit: (job: JobUpdate) => void;
beforeEach(() => {
  vi.mocked(native.subscribe)
    .mockReset()
    .mockImplementation(async (callback) => {
      emit = callback;
      return vi.fn<() => void>();
    });
  vi.mocked(native.close).mockReset().mockResolvedValue();
  vi.mocked(native.getJob).mockReset().mockResolvedValue(null);
  vi.mocked(native.cancel).mockReset().mockResolvedValue();
});
it("keeps terminal states terminal", () => {
  const done = makeJob();
  expect(mergeJob([done], makeJob("job-1", "running"))).toEqual([done]);
});
it("reconciles completion before the start promise resolves exactly once", async () => {
  const errors = vi.fn(),
    accepted = vi.fn(),
    start = deferred<string>();
  const { result } = renderHook(() => useJobs(errors));
  await waitFor(() => expect(emit).toBeTypeOf("function"));
  let pending!: Promise<string>;
  act(() => {
    pending = result.current.run("eda", () => start.promise, accepted);
    emit(makeJob());
  });
  vi.mocked(native.getJob).mockResolvedValue(makeJob());
  await act(async () => {
    start.resolve("job-1");
    await pending;
  });
  expect(accepted).toHaveBeenCalledTimes(1);
  act(() => emit(makeJob()));
  expect(accepted).toHaveBeenCalledTimes(1);
  expect(native.close).not.toHaveBeenCalled();
});
it("closes results from superseded jobs instead of accepting them", async () => {
  const accepted = vi.fn(),
    errors = vi.fn();
  const { result } = renderHook(() => useJobs(errors));
  await act(async () => {
    await result.current.run("query", async () => "old", accepted);
    await result.current.run("query", async () => "new", accepted);
  });
  act(() => emit(makeJob("old", "succeeded", "obsolete")));
  expect(accepted).not.toHaveBeenCalled();
  await waitFor(() => expect(native.close).toHaveBeenCalledWith("obsolete"));
  act(() => emit(makeJob("new", "succeeded", "current")));
  expect(accepted).toHaveBeenCalledTimes(1);
});
it("cleans a subscription registered after unmount", async () => {
  const registration = deferred<() => void>(),
    stop = vi.fn();
  vi.mocked(native.subscribe).mockReturnValue(registration.promise);
  const errors = vi.fn();
  const { unmount } = renderHook(() => useJobs(errors));
  unmount();
  await act(async () => registration.resolve(stop));
  expect(stop).toHaveBeenCalledTimes(1);
});

it("settles an in-flight start and releases its result before closing the workspace", async () => {
  const start = deferred<string>();
  const accepted = vi.fn();
  const errors = vi.fn();
  const { result } = renderHook(() => useJobs(errors));
  let pending!: Promise<string>;
  let closing!: Promise<void>;
  act(() => {
    pending = result.current.run("eda", () => start.promise, accepted);
    closing = result.current.settleAll();
  });
  vi.mocked(native.getJob).mockResolvedValue(makeJob());
  await act(async () => {
    start.resolve("job-1");
    await pending;
    await closing;
  });
  expect(accepted).not.toHaveBeenCalled();
  expect(native.close).toHaveBeenCalledTimes(1);
  expect(errors).not.toHaveBeenCalled();
});

it("settles pending neural jobs without retiring unrelated work", async () => {
  const start = deferred<string>();
  const trained = vi.fn();
  const queried = vi.fn();
  const { result } = renderHook(() => useJobs(vi.fn()));
  await act(async () => {
    await result.current.run("query", async () => "query-1", queried);
    const pending = result.current.run(
      "neural_training",
      () => start.promise,
      trained,
    );
    const closing = result.current.settleOwner("neural_training");
    vi.mocked(native.getJob).mockResolvedValue(makeJob("train-1", "running"));
    vi.mocked(native.cancel).mockImplementationOnce(async () => {
      vi.mocked(native.getJob).mockResolvedValue(
        makeJob("train-1", "cancelled"),
      );
    });
    start.resolve("train-1");
    await Promise.all([pending, closing]);
  });
  expect(native.cancel).toHaveBeenCalledTimes(1);
  expect(native.cancel).toHaveBeenCalledWith("train-1");
  expect(trained).not.toHaveBeenCalled();
  act(() => emit(makeJob("query-1")));
  expect(queried).toHaveBeenCalledTimes(1);
});

it("ignores job events from a previous workspace", async () => {
  const { result } = renderHook(() => useJobs(vi.fn()));
  act(() => emit(makeJob("previous-workspace")));
  expect(result.current.jobs).toEqual([]);
});

it("handles a job finishing between the cancellation check and the cancellation request", async () => {
  const accepted = vi.fn();
  const { result } = renderHook(() => useJobs(vi.fn()));
  vi.mocked(native.getJob).mockResolvedValueOnce(makeJob("job-1", "running"));
  await act(async () => {
    await result.current.run("eda", async () => "job-1", accepted);
  });
  vi.mocked(native.getJob)
    .mockResolvedValueOnce(makeJob("job-1", "running"))
    .mockResolvedValue(makeJob());
  vi.mocked(native.cancel).mockRejectedValueOnce({ code: "job_finished" });
  await act(async () => {
    await result.current.settleAll();
  });
  expect(native.cancel).toHaveBeenCalledWith("job-1");
  expect(native.close).toHaveBeenCalledTimes(1);
  expect(accepted).not.toHaveBeenCalled();
});
