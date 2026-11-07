import { useId, useRef, type ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";

export function ConvertCard({
  title,
  subtitle,
  icon,
  expanded,
  hidden,
  onToggle,
  footer,
  children,
}: {
  title: string;
  subtitle: string;
  icon: ReactNode;
  expanded: boolean;
  hidden: boolean;
  onToggle: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <section
      className="convert-card"
      aria-labelledby={id}
      hidden={hidden}
      onKeyDown={(event) => {
        if (event.key === "Escape" && expanded && !event.defaultPrevented) {
          event.preventDefault();
          onToggle();
          toggle.current?.focus();
        }
      }}
    >
      <header className="convert-card-heading">
        <span className="convert-card-icon" aria-hidden="true">
          {icon}
        </span>
        <div>
          <h2 id={id}>{title}</h2>
          <p>{subtitle}</p>
        </div>
        <button
          ref={toggle}
          className="convert-expand"
          aria-label={`${expanded ? "Restore" : "Expand"} ${title.toLowerCase()}`}
          title={expanded ? "Restore four cards (Esc)" : "Expand card"}
          aria-pressed={expanded}
          onClick={onToggle}
        >
          {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </header>
      <div
        className="convert-card-body"
        tabIndex={0}
        aria-label={`${title} controls`}
      >
        {children}
      </div>
      {footer && <footer className="convert-card-footer">{footer}</footer>}
    </section>
  );
}
