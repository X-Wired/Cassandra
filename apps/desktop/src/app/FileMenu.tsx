import { useEffect, useRef, useState } from "react";
import type { FileMenuAction, FileMenuState } from "../shared/native/types";
import "./file-menu.css";

export function FileMenu({
  hasProject,
  hasWorkspace,
  busy,
  onAction,
}: FileMenuState & { onAction: (action: FileMenuAction) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusLast = useRef(false);
  const items: {
    action: FileMenuAction;
    label: string;
    shortcut: string;
    disabled: boolean;
    separator?: boolean;
  }[] = [
    {
      action: "new_project",
      label: "New project…",
      shortcut: "Ctrl+N",
      disabled: false,
    },
    {
      action: "open_project",
      label: "Open project…",
      shortcut: "Ctrl+Shift+O",
      disabled: false,
    },
    {
      action: "open_file",
      label: "Open file…",
      shortcut: "Ctrl+O",
      disabled: false,
    },
    {
      action: "save_project",
      label: "Save project",
      shortcut: "Ctrl+S",
      disabled: !hasProject,
      separator: true,
    },
    {
      action: "close_project",
      label: hasWorkspace && !hasProject ? "Close file" : "Close project",
      shortcut: "Ctrl+Shift+W",
      disabled: !hasWorkspace,
    },
    {
      action: "exit",
      label: "Exit",
      shortcut: "Alt+F4",
      disabled: false,
      separator: true,
    },
  ];

  useEffect(() => {
    if (busy) setOpen(false);
  }, [busy]);
  useEffect(() => {
    if (!open) return;
    const buttons = panel.current?.querySelectorAll<HTMLButtonElement>(
      "button:not(:disabled)",
    );
    const index = focusLast.current ? (buttons?.length ?? 1) - 1 : 0;
    buttons?.[index]?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);
  useEffect(() => {
    const activate = (event: KeyboardEvent) => {
      if (
        !busy &&
        ((event.altKey && event.key.toLowerCase() === "f") ||
          event.key === "F10")
      ) {
        event.preventDefault();
        focusLast.current = false;
        setOpen((current) => !current);
        trigger.current?.focus();
      }
    };
    window.addEventListener("keydown", activate);
    return () => window.removeEventListener("keydown", activate);
  }, [busy]);

  return (
    <div
      className="app-menubar"
      role="menubar"
      aria-label="Application menu"
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        className="file-menu-trigger"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="file-menu-panel"
        aria-keyshortcuts="Alt+F"
        disabled={busy}
        onClick={() => {
          focusLast.current = false;
          setOpen((current) => !current);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            focusLast.current = event.key === "ArrowUp";
            setOpen(true);
          }
        }}
      >
        File
      </button>
      {open && (
        <div
          className="file-menu-panel"
          id="file-menu-panel"
          role="menu"
          aria-label="File"
          ref={panel}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setOpen(false);
              trigger.current?.focus();
            }
            if (event.key === "Tab") setOpen(false);
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                "button:not(:disabled)",
              ),
            );
            const current = buttons.findIndex(
              (button) => button === document.activeElement,
            );
            const next = {
              ArrowDown: (current + 1) % buttons.length,
              ArrowUp: (current + buttons.length - 1) % buttons.length,
              Home: 0,
              End: buttons.length - 1,
            }[event.key];
            if (next !== undefined) {
              event.preventDefault();
              buttons[next]?.focus();
            }
          }}
        >
          {items.map((item) => (
            <div role="none" key={item.action}>
              {item.separator && (
                <div role="separator" className="file-menu-separator" />
              )}
              <button
                className="file-menu-item"
                role="menuitem"
                tabIndex={-1}
                disabled={item.disabled}
                aria-disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  trigger.current?.focus();
                  onAction(item.action);
                }}
              >
                <span>{item.label}</span>
                <kbd aria-hidden="true">{item.shortcut}</kbd>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
