// Accessible toast notifications with optional Undo action (aria-live="polite").
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';

export type ToastItem = {
  id: number;
  text: string;
  kind?: 'info' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void;
};

type ShowToast = Omit<ToastItem, 'id'> & { durationMs?: number };

const ToastContext = createContext<((t: ShowToast) => void) | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    const t = timers.current.get(id);
    if (t) {
      window.clearTimeout(t);
      timers.current.delete(id);
    }
    setItems((list) => list.filter((x) => x.id !== id));
  }, []);

  const show = useCallback((toast: ShowToast) => {
    const id = nextId.current++;
    const duration = toast.durationMs ?? (toast.onAction ? 6000 : 4000);
    setItems((list) => [...list.slice(-2), { id, text: toast.text, kind: toast.kind, actionLabel: toast.actionLabel, onAction: toast.onAction }]);
    const timer = window.setTimeout(() => dismiss(id), duration);
    timers.current.set(id, timer);
  }, [dismiss]);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed inset-x-4 bottom-4 z-30 flex flex-col items-center gap-2 sm:inset-x-auto sm:right-5 sm:items-end"
      >
        {items.map((item) => {
          const tone = item.kind === 'error'
            ? 'border-warn/50 bg-warn-soft text-warn'
            : item.kind === 'success'
              ? 'border-good/40 bg-surface text-text'
              : 'border-line bg-surface text-text';
          return (
            <div
              key={item.id}
              role={item.kind === 'error' ? 'alert' : 'status'}
              className={`pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-xl border px-4 py-3 text-sm shadow-lg ${tone}`}
            >
              <span className="min-w-0 flex-1">{item.text}</span>
              {item.actionLabel && item.onAction && (
                <button
                  type="button"
                  onClick={() => { item.onAction?.(); dismiss(item.id); }}
                  className="shrink-0 rounded-md px-2 py-1 text-xs font-bold text-brand hover:bg-brand-soft"
                >
                  {item.actionLabel}
                </button>
              )}
              <button
                type="button"
                aria-label="Đóng thông báo"
                onClick={() => dismiss(item.id)}
                className="grid size-6 shrink-0 place-items-center rounded text-muted hover:bg-bg hover:text-text"
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) return () => {};
  return ctx;
}
