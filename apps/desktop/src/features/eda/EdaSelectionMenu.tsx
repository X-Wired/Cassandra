import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Database, FlaskConical } from "lucide-react";
import type { SelectionDestination } from "../../shared/native/types";

export function EdaSelectionMenu({
  x,
  y,
  canAdd,
  onAdd,
  onClose,
}: {
  x: number;
  y: number;
  canAdd: boolean;
  onAdd: (destination: SelectionDestination) => void;
  onClose: (restoreFocus: boolean) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
    (
      element.querySelector<HTMLButtonElement>("button:not(:disabled)") ??
      element
    ).focus();
  }, [x, y, canAdd]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target))
        onClose(false);
    };
    const dismiss = () => onClose(false);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [onClose]);
  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label="Data selection actions"
      tabIndex={-1}
      className="eda-selection-menu"
      style={{ left: x, top: y }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (["Escape", "Tab"].includes(event.key)) {
          event.preventDefault();
          onClose(true);
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
          return;
        event.preventDefault();
        const items = Array.from(
          menu.current?.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
          ) ?? [],
        );
        if (!items.length) return;
        const current = items.findIndex(
          (item) => item === document.activeElement,
        );
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) %
                items.length;
        items[next].focus();
      }}
    >
      <button
        role="menuitem"
        disabled={!canAdd}
        onClick={() => onAdd("source")}
      >
        <Database size={14} />
        Add as a source
      </button>
      <button
        role="menuitem"
        disabled={!canAdd}
        onClick={() => onAdd("sample")}
      >
        <FlaskConical size={14} />
        Add as a sample
      </button>
    </div>,
    document.body,
  );
}
