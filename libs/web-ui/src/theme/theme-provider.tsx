import { type ReactNode, useEffect, useSyncExternalStore } from 'react';

import {
  applyThemeToDocument,
  DARK_MEDIA_QUERY,
  getSystemPrefersDark,
  readStoredTheme,
  type ResolvedTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
  writeStoredTheme,
} from './theme';

interface ThemeSnapshot {
  readonly preference: ThemePreference;
  readonly resolvedTheme: ResolvedTheme;
}

const SERVER_SNAPSHOT: ThemeSnapshot = {
  preference: 'system',
  resolvedTheme: 'light',
};

const listeners = new Set<() => void>();
let inMemoryOverride: ThemePreference | undefined;
let cachedSnapshot: ThemeSnapshot = SERVER_SNAPSHOT;
let detachExternalListeners: (() => void) | undefined;

function computeClientSnapshot(): ThemeSnapshot {
  const preference = inMemoryOverride ?? readStoredTheme();
  const resolvedTheme = resolveTheme(preference, getSystemPrefersDark());
  if (cachedSnapshot.preference === preference && cachedSnapshot.resolvedTheme === resolvedTheme) {
    return cachedSnapshot;
  }
  cachedSnapshot = { preference, resolvedTheme };
  return cachedSnapshot;
}

function notifyListeners(): void {
  const snapshot = computeClientSnapshot();
  applyThemeToDocument(snapshot.preference, snapshot.resolvedTheme === 'dark');
  for (const listener of listeners) {
    listener();
  }
}

function handleMediaChange(): void {
  notifyListeners();
}

function handleStorage(event: StorageEvent): void {
  if (event.key === null || event.key === THEME_STORAGE_KEY) {
    inMemoryOverride = undefined;
    notifyListeners();
  }
}

function attachExternalListeners(): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  const media =
    typeof window.matchMedia === 'function' ? window.matchMedia(DARK_MEDIA_QUERY) : null;
  media?.addEventListener('change', handleMediaChange);
  window.addEventListener('storage', handleStorage);
  return () => {
    media?.removeEventListener('change', handleMediaChange);
    window.removeEventListener('storage', handleStorage);
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    detachExternalListeners = attachExternalListeners();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachExternalListeners?.();
      detachExternalListeners = undefined;
    }
  };
}

export function setThemePreference(preference: ThemePreference): void {
  inMemoryOverride = preference;
  writeStoredTheme(preference);
  notifyListeners();
}

/** Resets in-memory theme state between browser tests. */
export function resetThemeState(): void {
  inMemoryOverride = undefined;
  writeStoredTheme('system');
  cachedSnapshot = SERVER_SNAPSHOT;
  if (typeof document !== 'undefined') {
    document.documentElement.classList.remove('dark');
  }
}

export interface UseThemeResult extends ThemeSnapshot {
  readonly setPreference: (preference: ThemePreference) => void;
}

/** Reads and updates the Owner's theme preference (`system`, `light`, or `dark`). */
export function useTheme(): UseThemeResult {
  const snapshot = useSyncExternalStore(subscribe, computeClientSnapshot, () => SERVER_SNAPSHOT);
  return {
    preference: snapshot.preference,
    resolvedTheme: snapshot.resolvedTheme,
    setPreference: setThemePreference,
  };
}

/** Keeps `<html class="dark">` synchronized with system changes and overrides while mounted. */
export function ThemeProvider({ children }: { readonly children: ReactNode }) {
  const { preference, resolvedTheme } = useTheme();
  useEffect(() => {
    applyThemeToDocument(preference, resolvedTheme === 'dark');
  }, [preference, resolvedTheme]);
  return children;
}
