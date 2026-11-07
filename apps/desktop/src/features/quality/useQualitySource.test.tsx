import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useQualitySource } from "./useQualitySource";
import { native } from "../../shared/native/commands";
import {
  defaultReadOptions,
  type SourceMetadata,
} from "../../shared/native/types";
import { makeQualitySource } from "../../test/quality";
import { deferred } from "../../test/fixtures";
vi.mock("../../shared/native/commands", () => ({
  native: { inspectSource: vi.fn() },
}));
beforeEach(() => vi.resetAllMocks());
it("aborts superseded inspections and ignores a late response from the previous dataset", async () => {
  const first = deferred<SourceMetadata>(),
    second = deferred<SourceMetadata>();
  vi.mocked(native.inspectSource)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { result, rerender, unmount } = renderHook(
    ({ path }) => useQualitySource(path, defaultReadOptions()),
    { initialProps: { path: "D:/first.csv" } },
  );
  const signal = vi.mocked(native.inspectSource).mock.calls[0][2];
  rerender({ path: "D:/second.csv" });
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    second.resolve(makeQualitySource("D:/second.csv"));
    first.resolve(makeQualitySource("D:/first.csv"));
  });
  expect(result.current.state?.status).toBe("ready");
  expect(result.current.state?.path).toBe("D:/second.csv");
  expect(native.inspectSource).toHaveBeenCalledTimes(2);
  unmount();
  expect(vi.mocked(native.inspectSource).mock.calls[1][2]?.aborted).toBe(true);
});
it("shows a failed inspection and retries without retaining a dataset session", async () => {
  vi.mocked(native.inspectSource)
    .mockRejectedValueOnce(new Error("Unreadable source"))
    .mockResolvedValueOnce(makeQualitySource());
  const { result } = renderHook(() =>
    useQualitySource("D:/sales.csv", defaultReadOptions()),
  );
  await waitFor(() => expect(result.current.state?.status).toBe("error"));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.state?.status).toBe("ready"));
});
