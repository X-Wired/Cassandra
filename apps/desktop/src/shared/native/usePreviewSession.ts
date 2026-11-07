import { useCallback, useEffect, useRef, useState } from "react";
import { native } from "./commands";
import type { DataPreview } from "./types";

export function usePreviewSession(onError: (error: unknown) => void) {
  const [preview, setPreview] = useState<DataPreview | null>(null),
    [busy, setBusy] = useState(false);
  const id = useRef<string | null>(null),
    generation = useRef(0),
    errors = useRef(onError);
  errors.current = onError;
  const close = useCallback((session: string) => {
    void native.close(session).catch((error) => errors.current(error));
  }, []);
  const adopt = useCallback(
    (next: DataPreview | null) => {
      generation.current++;
      if (id.current && id.current !== next?.dataset_id) close(id.current);
      id.current = next?.dataset_id ?? null;
      setPreview(next);
      setBusy(false);
    },
    [close],
  );
  const page = useCallback(async (offset: number) => {
    const session = id.current;
    if (!session) return;
    const request = ++generation.current;
    setBusy(true);
    try {
      const next = await native.preview(session, offset);
      if (request === generation.current && id.current === session)
        setPreview(next);
    } catch (error) {
      if (request === generation.current) errors.current(error);
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }, []);
  useEffect(
    () => () => {
      generation.current++;
      if (id.current) {
        close(id.current);
        id.current = null;
      }
    },
    [close],
  );
  return {
    preview,
    busy,
    adopt,
    page,
    clear: useCallback(() => adopt(null), [adopt]),
  };
}
