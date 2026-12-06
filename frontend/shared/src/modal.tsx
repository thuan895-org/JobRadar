// Accessible modal dialogs replacing browser confirm() and prompt().
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from './ui';

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Xác nhận',
  cancelLabel = 'Huỷ',
  variant = 'danger',
  busy = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'primary' | 'danger';
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={descId}
      onClose={onClose}
      onClick={(e) => { if (e.target === ref.current && !busy) ref.current.close(); }}
      className="m-auto w-[min(460px,calc(100vw-1.5rem))] rounded-2xl border border-line bg-surface p-0 text-text shadow-xl backdrop:bg-black/50"
    >
      <div className="space-y-4 p-5">
        <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
        <p id={descId} className="text-sm leading-relaxed whitespace-pre-line text-muted">{message}</p>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" disabled={busy} onClick={() => ref.current?.close()}>{cancelLabel}</Button>
          <Button type="button" variant={variant} busy={busy} onClick={() => void onConfirm()}>{confirmLabel}</Button>
        </div>
      </div>
    </dialog>
  );
}

export function PromptDialog({
  open,
  title,
  label,
  placeholder = '',
  confirmLabel = 'Xác nhận',
  cancelLabel = 'Huỷ',
  maxLength = 500,
  busy = false,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  label: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  maxLength?: number;
  busy?: boolean;
  onSubmit: (value: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const inputId = useId();
  const [value, setValue] = useState('');

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open) {
      setValue('');
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => { if (e.target === ref.current && !busy) ref.current.close(); }}
      className="m-auto w-[min(480px,calc(100vw-1.5rem))] rounded-2xl border border-line bg-surface p-0 text-text shadow-xl backdrop:bg-black/50"
    >
      <form
        className="space-y-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = value.trim();
          if (trimmed) void onSubmit(trimmed);
        }}
      >
        <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
        <label htmlFor={inputId} className="block">
          <span className="mb-1.5 block text-sm font-medium">{label}</span>
          <textarea
            id={inputId}
            rows={3}
            required
            maxLength={maxLength}
            value={value}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
            className="w-full rounded-lg border border-line bg-surface px-3.5 py-2.5 text-[15px] leading-relaxed focus:border-brand focus:outline-none focus:ring-3 focus:ring-brand/20"
          />
          <span className="mt-1 block text-right text-xs text-muted">{value.length}/{maxLength}</span>
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" disabled={busy} onClick={() => ref.current?.close()}>{cancelLabel}</Button>
          <Button type="submit" variant="danger" busy={busy} disabled={!value.trim()}>{confirmLabel}</Button>
        </div>
      </form>
    </dialog>
  );
}
