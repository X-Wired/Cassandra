import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { fallbackQueryFits, queryPageEnd, queryPageStart } from "./textPages";
import "./paged-text.css";

export type PagedTextEditorHandle = {
  insert: (fragment: string) => void;
  focus: () => void;
};

export const PagedTextEditor = forwardRef<
  PagedTextEditorHandle,
  {
    value: string;
    onChange: (value: string) => void;
    label: string;
    query?: boolean;
  }
>(function PagedTextEditor(
  { value: text, onChange, label, query = false },
  ref,
) {
  const field = useRef<HTMLTextAreaElement>(null),
    measure = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<[number, number] | null>(null);
  const wholeSelection = useRef(false);
  const [isWholeTextSelected, setWholeTextSelected] = useState(false);
  const history = useRef<{ past: string[]; future: string[] }>({
    past: [],
    future: [],
  });
  const [pageStart, setPageStart] = useState(0);
  const start = Math.min(pageStart, text.length);
  const [end, setEnd] = useState(() =>
    queryPageEnd(text, 0, fallbackQueryFits),
  );
  const fits = useCallback((text: string) => {
    if (
      !field.current?.clientWidth ||
      !field.current.clientHeight ||
      !measure.current
    )
      return fallbackQueryFits(text);
    measure.current.style.width = `${field.current.clientWidth}px`;
    measure.current.value = text;
    return measure.current.scrollHeight <= field.current.clientHeight;
  }, []);

  useLayoutEffect(() => {
    const update = () => setEnd(queryPageEnd(text, start, fits));
    update();
    if (!field.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(field.current);
    return () => observer.disconnect();
  }, [text, start, fits]);

  useLayoutEffect(() => {
    const selection = pendingSelection.current;
    if (
      selection &&
      field.current &&
      selection[0] >= start &&
      selection[1] <= end
    ) {
      field.current.setSelectionRange(
        selection[0] - start,
        selection[1] - start,
      );
      field.current.scrollTop = 0;
      field.current.scrollLeft = 0;
      pendingSelection.current = null;
    }
  }, [text, start, end]);

  const replaceFragment = useCallback(
    (value: string, selectionStart: number, selectionEnd: number) => {
      const replaceAll = wholeSelection.current;
      const base = replaceAll ? 0 : start;
      const next = replaceAll
        ? value
        : text.slice(0, start) + value + text.slice(end);
      const caret = base + selectionEnd;
      history.current = {
        past: [...history.current.past, text].slice(-32),
        future: [],
      };
      wholeSelection.current = false;
      setWholeTextSelected(false);
      if (replaceAll) setPageStart(0);
      pendingSelection.current = [base + selectionStart, caret];
      if (!fits(value.slice(0, selectionEnd)))
        setPageStart(queryPageStart(next, caret, fits));
      onChange(next);
    },
    [text, start, end, fits, onChange],
  );

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        field.current?.focus();
      },
      insert(fragment) {
        const editor = field.current;
        if (!editor) return;
        const left = editor.value.slice(0, editor.selectionStart),
          right = editor.value.slice(editor.selectionEnd);
        const insertion = `${left && !/\s$/.test(left) ? " " : ""}${fragment}${right && !/^[\s.,;)]/.test(right) ? " " : ""}`;
        const caret = left.length + insertion.length;
        replaceFragment(left + insertion + right, caret, caret);
        editor.focus();
      },
    }),
    [replaceFragment],
  );
  const showPage = (offset: number) => {
    wholeSelection.current = false;
    setWholeTextSelected(false);
    pendingSelection.current = null;
    setPageStart(offset);
  };

  return (
    <div className="paged-text-editor">
      <textarea
        ref={field}
        className="paged-text-text"
        aria-label={label}
        spellCheck={false}
        wrap="soft"
        value={text.slice(start, end)}
        onPointerDown={() => {
          wholeSelection.current = false;
          setWholeTextSelected(false);
        }}
        onKeyDown={(event) => {
          const modifier = event.ctrlKey || event.metaKey;
          const key = event.key.toLowerCase();
          if (modifier && key === "a") {
            event.preventDefault();
            wholeSelection.current = true;
            setWholeTextSelected(true);
            event.currentTarget.select();
          } else if (modifier && (key === "z" || key === "y")) {
            event.preventDefault();
            const redo = key === "y" || event.shiftKey;
            const stack = redo ? history.current.future : history.current.past;
            const previous = stack.pop();
            if (previous === undefined) return;
            (redo ? history.current.past : history.current.future).push(text);
            wholeSelection.current = false;
            setWholeTextSelected(false);
            pendingSelection.current = null;
            setPageStart(0);
            onChange(previous);
          } else if (
            [
              "ArrowLeft",
              "ArrowRight",
              "ArrowUp",
              "ArrowDown",
              "Home",
              "End",
              "Escape",
            ].includes(event.key)
          ) {
            wholeSelection.current = false;
            setWholeTextSelected(false);
          }
        }}
        onCopy={(event) => {
          if (!wholeSelection.current) return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", text);
        }}
        onCut={(event) => {
          if (!wholeSelection.current) return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", text);
          replaceFragment("", 0, 0);
        }}
        onChange={(event) =>
          replaceFragment(
            event.target.value,
            event.target.selectionStart,
            event.target.selectionEnd,
          )
        }
      />
      <textarea
        ref={measure}
        className="paged-text-text paged-text-measure"
        aria-hidden="true"
        tabIndex={-1}
        readOnly
      />
      <div className="paged-text-footer">
        <span title="Ctrl/Cmd+A selects the full text. Copy, cut, undo and redo apply to the full source.">
          {isWholeTextSelected
            ? query
              ? "Entire query selected"
              : "Entire text selected"
            : text.length
              ? start === text.length
                ? `End of ${query ? "query" : "text"} · ${text.length.toLocaleString()} characters`
                : `Characters ${start + 1}–${Math.min(end, text.length)} of ${text.length.toLocaleString()}`
              : query
                ? "Enter a query"
                : "Enter text"}{" "}
          �{query && "� runs full query"}
        </span>
        <div>
          <button
            aria-label={query ? "Previous query text" : "Previous text page"}
            disabled={start === 0}
            onClick={() => showPage(queryPageStart(text, start, fits))}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            aria-label={query ? "Next query text" : "Next text page"}
            disabled={end >= text.length}
            onClick={() => showPage(end)}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
});
