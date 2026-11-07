import { useLayoutEffect, useRef, useState } from "react";

// Keep each page within the measured table area, including after window resize.
export function useTableCapacity(
  view = "table",
  rowHeight = 27,
  headerHeight = 27,
) {
  const ref = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(4);
  useLayoutEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      setCapacity(
        Math.max(
          1,
          Math.min(
            30,
            Math.floor((entry.contentRect.height - headerHeight) / rowHeight),
          ),
        ),
      );
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [view, rowHeight, headerHeight]);
  return { ref, capacity };
}
