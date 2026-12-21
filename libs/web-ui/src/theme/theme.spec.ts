import { describe, expect, test } from 'vitest';

import {
  DARK_MEDIA_QUERY,
  isThemePreference,
  resolveTheme,
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
} from './theme';

describe('theme helpers', () => {
  test('recognizes valid theme preferences', () => {
    expect(isThemePreference('system')).toBe(true);
    expect(isThemePreference('light')).toBe(true);
    expect(isThemePreference('dark')).toBe(true);
    expect(isThemePreference('sepia')).toBe(false);
    expect(isThemePreference(null)).toBe(false);
    expect(isThemePreference(undefined)).toBe(false);
  });

  test('resolves system preference from media query and respects explicit overrides', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });

  test('init script references the storage key and dark media query', () => {
    expect(THEME_INIT_SCRIPT).toContain(THEME_STORAGE_KEY);
    expect(THEME_INIT_SCRIPT).toContain(DARK_MEDIA_QUERY);
    expect(THEME_INIT_SCRIPT.startsWith('(function(){')).toBe(true);
    expect(THEME_INIT_SCRIPT.endsWith(')()')).toBe(true);
  });
});
