import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { usePreviewSession } from "./usePreviewSession";
import { native } from "./commands";
import { deferred, makeProfile } from "../../test/fixtures";
import type { DataPreview } from "./types";
vi.mock("./commands", () => ({ native: { preview: vi.fn(), close: vi.fn() } }));
beforeEach(() => {
  vi.mocked(native.preview).mockReset();
  vi.mocked(native.close).mockReset().mockResolvedValue();
});
it("ignores obsolete pages and releases a replaced dataset", async () => {
  const errors = vi.fn();
  const { result, unmount } = renderHook(() => usePreviewSession(errors));
  const first = deferred<DataPreview>(),
    second = deferred<DataPreview>();
  act(() => result.current.adopt(makeProfile("a").preview));
  vi.mocked(native.preview)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  let a!: Promise<void>, b!: Promise<void>;
  act(() => {
    a = result.current.page(100);
    b = result.current.page(200);
  });
  await act(async () => {
    second.resolve({ ...makeProfile("a").preview, offset: 200 });
    await b;
    first.resolve({ ...makeProfile("a").preview, offset: 100 });
    await a;
  });
  expect(result.current.preview?.offset).toBe(200);
  act(() => result.current.adopt(makeProfile("b").preview));
  await waitFor(() => expect(native.close).toHaveBeenCalledWith("a"));
  unmount();
  expect(native.close).toHaveBeenCalledWith("b");
  expect(errors).not.toHaveBeenCalled();
});
