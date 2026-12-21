import { setTestLocale } from '@c3/web-i18n/testing';
import { expectNoA11yViolations } from '@c3/web-util/a11y';
import { afterEach, expect, test } from 'vitest';
import { render } from 'vitest-browser-react';

import { resetThemeState, THEME_STORAGE_KEY, ThemeProvider } from '../theme';

import '../theme.css';

import { ThemeSwitcher } from './theme-switcher';

afterEach(() => {
  resetThemeState();
  setTestLocale('en');
});

test('switches between system, light and dark themes and updates the document class', async () => {
  const screen = await render(
    <ThemeProvider>
      <ThemeSwitcher />
    </ThemeProvider>,
  );

  const group = screen.getByRole('group', { name: 'Theme' });
  const systemBtn = group.getByRole('button', { name: 'System' });
  const lightBtn = group.getByRole('button', { name: 'Light' });
  const darkBtn = group.getByRole('button', { name: 'Dark' });

  await expect.element(systemBtn).toHaveAttribute('aria-pressed', 'true');
  await expectNoA11yViolations(screen.container);

  await darkBtn.click();
  await expect.element(darkBtn).toHaveAttribute('aria-pressed', 'true');
  expect(document.documentElement.classList.contains('dark')).toBe(true);
  expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  await expectNoA11yViolations(screen.container);

  await lightBtn.click();
  await expect.element(lightBtn).toHaveAttribute('aria-pressed', 'true');
  expect(document.documentElement.classList.contains('dark')).toBe(false);
  expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

  await systemBtn.click();
  await expect.element(systemBtn).toHaveAttribute('aria-pressed', 'true');
  expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
});

test('renders translated labels in Vietnamese', async () => {
  setTestLocale('vi');
  const screen = await render(
    <ThemeProvider>
      <ThemeSwitcher />
    </ThemeProvider>,
  );

  const group = screen.getByRole('group', { name: 'Giao diện' });
  await expect.element(group.getByRole('button', { name: 'Hệ thống' })).toBeVisible();
  await expect.element(group.getByRole('button', { name: 'Sáng' })).toBeVisible();
  await expect.element(group.getByRole('button', { name: 'Tối' })).toBeVisible();
  await expectNoA11yViolations(screen.container);
});
