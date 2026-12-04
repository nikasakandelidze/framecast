import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { IconCheck, IconSparkle, IconX } from "./Icons";

export type ToastKind = "default" | "claude" | "success" | "error";
export interface ToastInput {
  text: ReactNode;
  kind?: ToastKind;
  action?: { label: string; onClick: () => void };
  duration?: number;
}
interface ToastItem extends ToastInput {
  id: number;
  leaving?: boolean;
}

let items: ToastItem[] = [];
let seq = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((s) => s());

function dismiss(id: number) {
  items = items.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  emit();
  setTimeout(() => {
    items = items.filter((t) => t.id !== id);
    emit();
  }, 220);
}

/** Show a toast. Newest stays at the bottom; at most 4 are visible. */
export function toast(t: ToastInput) {
  const id = ++seq;
  items = [...items.filter((x) => !x.leaving).slice(-3), { ...t, id }];
  emit();
  setTimeout(() => dismiss(id), t.duration ?? (t.action ? 5000 : 3200));
  return id;
}

export function Toaster() {
  const list = useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => items,
  );
  return (
    <div className="toaster" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.kind ?? "default"} ${t.leaving ? "leaving" : ""}`} style={{ ["--dur" as string]: `${t.duration ?? (t.action ? 5000 : 3200)}ms` }}>
          {t.kind === "claude" && <IconSparkle size={15} className="toast-icon claude" />}
          {t.kind === "success" && <IconCheck size={15} className="toast-icon ok" />}
          <span className="toast-text">{t.text}</span>
          {t.action && (
            <button
              className="toast-action"
              onClick={() => {
                t.action!.onClick();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            <IconX size={13} />
          </button>
          <span className="toast-timer" />
        </div>
      ))}
    </div>
  );
}

/** Keeps something mounted for `ms` after `open` turns false so it can play an exit animation. */
export function usePresence(open: boolean, ms = 200) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) setMounted(true);
    else if (mounted) {
      const t = setTimeout(() => setMounted(false), ms);
      return () => clearTimeout(t);
    }
  }, [open, ms, mounted]);
  return { mounted: open || mounted, leaving: !open && mounted };
}
