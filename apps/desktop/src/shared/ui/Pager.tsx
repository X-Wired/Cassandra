import { ChevronLeft, ChevronRight } from "lucide-react";
import "./bounded.css";

export function Pager({
  label,
  offset,
  size,
  total,
  onPage,
  disabled = false,
}: {
  label: string;
  offset: number;
  size: number;
  total: number;
  onPage: (offset: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="bounded-pager">
      <span>
        {total
          ? `${offset + 1}–${Math.min(offset + size, total)} of ${total.toLocaleString()}`
          : "0 items"}{" "}
        {label.toLowerCase()}
      </span>
      <div>
        <button
          aria-label={`Previous ${label.toLowerCase()}`}
          disabled={disabled || offset === 0}
          onClick={() => onPage(Math.max(0, offset - size))}
        >
          <ChevronLeft size={14} />
        </button>
        <button
          aria-label={`Next ${label.toLowerCase()}`}
          disabled={disabled || offset + size >= total}
          onClick={() => onPage(offset + size)}
        >
          <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}
