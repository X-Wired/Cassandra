import { useCallback, useRef, useState } from "react";

export type NotificationInput = {
  type: "info" | "success" | "warning" | "error";
  title: string;
  description: string;
  key?: string;
  action?: { label: string; onClick: () => void };
};
export type Notification = NotificationInput & { id: string; revision: number };

export function useNotifications() {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const sequence = useRef(0);
  const notify = useCallback((input: NotificationInput) => {
    const revision = ++sequence.current;
    setNotifications((current) => {
      const existing = current.find(
        (item) =>
          (input.key && item.key === input.key) ||
          (item.type === input.type &&
            item.description === input.description &&
            (input.type === "error" || item.title === input.title)),
      );
      // Keep an actionable error when a generic catch reports the same failure.
      if (!input.key && existing?.key) return current;
      const next = {
        ...input,
        id: existing?.id ?? `notification-${revision}`,
        revision,
      };
      const queued = [...current.filter((item) => item.id !== next.id), next];
      while (queued.length > 3) {
        const transient = queued.findIndex((item) => item.type !== "error");
        const removable =
          transient >= 0
            ? transient
            : Math.max(
                0,
                queued.findIndex((item) => item.key !== "autosave"),
              );
        queued.splice(removable, 1);
      }
      return queued;
    });
  }, []);
  const dismiss = useCallback((id: string) => {
    setNotifications((current) =>
      current.filter((item) => item.id !== id && item.key !== id),
    );
  }, []);
  const clear = useCallback(() => setNotifications([]), []);
  return { notifications, notify, dismiss, clear };
}
