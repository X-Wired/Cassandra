import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  CheckCircle2,
  Info,
  TriangleAlert,
  X,
} from "lucide-react";
import type { Notification } from "./useNotifications";
import "./notifications.css";

const durations = { info: 6000, success: 5000, warning: 9000, error: null };
const icons = {
  info: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  error: AlertCircle,
};

function NotificationCard({
  item,
  inactive,
  onDismiss,
}: {
  item: Notification;
  inactive: boolean;
  onDismiss: (id: string) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const duration = durations[item.type];
  const remaining = useRef(duration ?? 0);
  const paused = inactive || hovered || focused;
  useEffect(() => {
    remaining.current = duration ?? 0;
  }, [item.revision, duration]);
  useEffect(() => {
    if (duration === null || paused) return;
    const started = Date.now();
    const timer = window.setTimeout(
      () => onDismiss(item.id),
      remaining.current,
    );
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(
        0,
        remaining.current - (Date.now() - started),
      );
    };
  }, [duration, item.id, item.revision, onDismiss, paused]);
  const Icon = icons[item.type];
  return (
    <article
      className={`notification-toast notification-${item.type}`}
      role={item.type === "error" ? "alert" : "status"}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-atomic="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setFocused(false);
      }}
    >
      <Icon className="notification-icon" size={18} aria-hidden="true" />
      <div className="notification-content">
        <h2 id={titleId}>{item.title}</h2>
        <p id={descriptionId} title={item.description}>
          {item.description}
        </p>
        {item.action && (
          <button className="notification-action" onClick={item.action.onClick}>
            {item.action.label}
          </button>
        )}
      </div>
      <button
        className="notification-dismiss"
        aria-label={`Dismiss ${item.title}`}
        title="Dismiss notification"
        onClick={() => onDismiss(item.id)}
      >
        <X size={15} />
      </button>
    </article>
  );
}

export function Notifications({
  items,
  onDismiss,
}: {
  items: Notification[];
  onDismiss: (id: string) => void;
}) {
  const [inactive, setInactive] = useState(
    () => document.visibilityState === "hidden",
  );
  useEffect(() => {
    const blur = () => setInactive(true);
    const focus = () => setInactive(document.visibilityState === "hidden");
    const visibility = () => setInactive(document.visibilityState === "hidden");
    window.addEventListener("blur", blur);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  return items.length
    ? createPortal(
        <section className="notification-stack" aria-label="Notifications">
          {items.map((item) => (
            <NotificationCard
              key={item.id}
              item={item}
              inactive={inactive}
              onDismiss={onDismiss}
            />
          ))}
        </section>,
        document.body,
      )
    : null;
}
