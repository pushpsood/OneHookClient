import { useEffect, useState } from 'react';

export type Theme = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'onehook_app_theme';

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function getStoredTheme(): Theme {
  try {
    const stored = typeof window !== 'undefined' && window.localStorage?.getItem?.(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // Storage can be disabled in private browsing.
  }
  return 'system';
}

export function resolveTheme(theme: Theme): ResolvedTheme {
  if (theme === 'system') {
    return getSystemTheme();
  }
  return theme;
}

// Global listeners for reactive theme changes across app components
type ThemeListener = (theme: Theme, resolved: ResolvedTheme) => void;
const listeners = new Set<ThemeListener>();

let currentTheme: Theme = typeof window !== 'undefined' ? getStoredTheme() : 'system';
let currentResolved: ResolvedTheme = typeof window !== 'undefined' ? resolveTheme(currentTheme) : 'light';

if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (currentTheme === 'system') {
      currentResolved = getSystemTheme();
      listeners.forEach((l) => l(currentTheme, currentResolved));
    }
  });
}

// The boot splash sets this up before React loads. Keep browser icons in sync with live changes.
if (typeof document !== 'undefined') {
  const updateBrand = (_theme: Theme, mode: ResolvedTheme) => {
    document.documentElement.dataset.brandTheme = mode;
    document.querySelectorAll<HTMLLinkElement>('link[data-brand-icon]').forEach((link) => {
      link.media = link.dataset.brandIcon === mode ? 'all' : 'not all';
    });
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'dark' ? '#121212' : '#FDFDFD');
  };
  updateBrand(currentTheme, currentResolved);
  listeners.add(updateBrand);
}

export function setAppTheme(newTheme: Theme) {
  currentTheme = newTheme;
  currentResolved = resolveTheme(newTheme);
  try {
    if (typeof window !== 'undefined') window.localStorage?.setItem?.(STORAGE_KEY, newTheme);
  } catch {
    // Keep the current tab responsive even when storage is unavailable.
  }
  listeners.forEach((l) => l(currentTheme, currentResolved));
}

export function toggleAppTheme() {
  const next = currentResolved === 'dark' ? 'light' : 'dark';
  setAppTheme(next);
}

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(currentTheme);
  const [resolvedTheme, setResolvedState] = useState<ResolvedTheme>(currentResolved);

  useEffect(() => {
    const listener: ThemeListener = (t, r) => {
      setThemeState(t);
      setResolvedState(r);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  return {
    theme,
    resolvedTheme,
    setTheme: setAppTheme,
    toggleTheme: toggleAppTheme,
    isDark: resolvedTheme === 'dark',
  };
}
