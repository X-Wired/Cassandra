import { useId, type ReactNode, type KeyboardEventHandler } from "react";
export { useTableCapacity } from "../../shared/ui/useTableCapacity";
import { BarChart3, ChevronLeft, ChevronRight } from "lucide-react";

export function EdaCard({
  title,
  subtitle,
  badge,
  children,
  actions,
  className = "",
  onKeyDown,
}: {
  title: string;
  subtitle: string;
  badge?: string;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
}) {
  const id = useId();
  return (
    <section
      className={`eda-card ${className}`}
      aria-labelledby={id}
      onKeyDown={onKeyDown}
    >
      <header className="eda-card-heading">
        <div>
          <h2 id={id}>{title}</h2>
          <p>{subtitle}</p>
        </div>
        {badge && <span className="eda-badge">{badge}</span>}
        {actions}
      </header>
      <div className="eda-card-body">{children}</div>
    </section>
  );
}

export function EdaSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="eda-select">
      <span>{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </label>
  );
}

export function EdaMetric({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string;
}) {
  return (
    <div className="eda-metric">
      <span>{label}</span>
      <strong title={value}>{value}</strong>
      {detail && <small title={detail}>{detail}</small>}
    </div>
  );
}

export function EdaEmpty({ text }: { text: string }) {
  return (
    <div className="eda-card-empty">
      <BarChart3 size={20} />
      <span>{text}</span>
    </div>
  );
}

export function EdaPager({
  label,
  offset,
  size,
  total,
  onPage,
}: {
  label: string;
  offset: number;
  size: number;
  total: number;
  onPage: (offset: number) => void;
}) {
  return (
    <div className="eda-pager">
      <span>
        {total
          ? `${offset + 1}–${Math.min(offset + size, total)} of ${total.toLocaleString()}`
          : "0 items"}{" "}
        {label.toLowerCase()}
      </span>
      <div>
        <button
          aria-label={`Previous ${label.toLowerCase()}`}
          disabled={offset === 0}
          onClick={() => onPage(Math.max(0, offset - size))}
        >
          <ChevronLeft size={14} />
        </button>
        <button
          aria-label={`Next ${label.toLowerCase()}`}
          disabled={offset + size >= total}
          onClick={() => onPage(offset + size)}
        >
          <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}

export const fmt = (value?: number | null) =>
  value == null || !Number.isFinite(value) ? "N/A" : value.toPrecision(4);
