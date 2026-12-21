export const THEME_STORAGE_KEY = 'c3-theme';

export const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;

export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export type ResolvedTheme = 'light' | 'dark';

/**
 * Blocking inline script rendered inside `<ScriptOnce>` in `<head>`.
 * Applies `.dark` to `<html>` before the first paint so dark mode never flashes on load.
 */
export const THEME_INIT_SCRIPT = `(function(){var s=null;try{s=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})}catch{}var d=s==="dark"||(s!=="light"&&typeof window.matchMedia==="function"&&window.matchMedia(${JSON.stringify(DARK_MEDIA_QUERY)}).matches);document.documentElement.classList.toggle("dark",d)})()`;

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === 'dark') {
    return 'dark';
  }
  if (preference === 'light') {
    return 'light';
  }
  return prefersDark ? 'dark' : 'light';
}

export function readStoredTheme(): ThemePreference {
  if (typeof window === 'undefined') {
    return 'system';
  }
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(raw) ? raw : 'system';
  } catch {
    return 'system';
  }
}

export function writeStoredTheme(preference: ThemePreference): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (preference === 'system') {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    }
  } catch {
    // Ignore storage errors (private browsing, disabled storage); in-memory state still updates.
  }
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(DARK_MEDIA_QUERY).matches;
}

export function applyThemeToDocument(
  preference: ThemePreference,
  prefersDark: boolean = getSystemPrefersDark(),
): ResolvedTheme {
  const resolved = resolveTheme(preference, prefersDark);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    const nextDark = resolved === 'dark';
    if (root.classList.contains('dark') !== nextDark) {
      root.classList.add('theme-switching');
      root.classList.toggle('dark', nextDark);
      // Flush styles while transitions are suspended so surfaces and text switch in the same frame.
      document.body.getBoundingClientRect();
      root.classList.remove('theme-switching');
    }
  }
  return resolved;
}
