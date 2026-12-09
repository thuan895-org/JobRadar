// Theme switcher: system (default) / light / dark, persisted in localStorage.
import { useEffect, useState } from 'react';

export type ThemeMode = 'system' | 'light' | 'dark';
const KEY = 'njd_theme';

function readTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  if (mode === 'system') delete root.dataset.theme;
  else root.dataset.theme = mode;
}

// Apply saved preference immediately on module load to avoid theme flash.
if (typeof document !== 'undefined') applyTheme(readTheme());

export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(readTheme);
  useEffect(() => {
    applyTheme(mode);
    try {
      if (mode === 'system') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, mode);
    } catch { /* private mode */ }
  }, [mode]);
  const cycle = () => setMode((m) => (m === 'system' ? 'light' : m === 'light' ? 'dark' : 'system'));
  return { mode, setMode, cycle };
}

const LABELS: Record<ThemeMode, { icon: string; title: string }> = {
  system: { icon: '◐', title: 'Giao diện theo hệ thống (bấm để chuyển sang Sáng)' },
  light: { icon: '☀', title: 'Giao diện Sáng (bấm để chuyển sang Tối)' },
  dark: { icon: '☾', title: 'Giao diện Tối (bấm để chuyển theo hệ thống)' },
};

export function ThemeToggle() {
  const { mode, cycle } = useTheme();
  const info = LABELS[mode];
  return (
    <button
      type="button"
      onClick={cycle}
      title={info.title}
      aria-label={info.title}
      className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-surface text-sm text-muted transition hover:border-brand hover:text-text"
    >
      <span aria-hidden="true">{info.icon}</span>
    </button>
  );
}
