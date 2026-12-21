import type { Page } from '@playwright/test';

import { expect, pageProblems, test } from '../harness';

interface ThemeObservation {
  bodyCreatedHasDark: boolean | null;
  domContentLoadedHasDark: boolean | null;
  domContentLoadedBackground: string | null;
  domContentLoadedColorScheme: string | null;
  firstPaintHasDark: boolean | null;
  firstPaintBackground: string | null;
  firstPaintColorScheme: string | null;
  readonly darkClassChanges: boolean[];
}

declare global {
  interface Window {
    c3ThemeObservation?: ThemeObservation;
  }
}

/** Installs an init script before navigation to capture theme state before and during first paint. */
async function watchInitialTheme(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const observation: ThemeObservation = {
      bodyCreatedHasDark: null,
      domContentLoadedHasDark: null,
      domContentLoadedBackground: null,
      domContentLoadedColorScheme: null,
      firstPaintHasDark: null,
      firstPaintBackground: null,
      firstPaintColorScheme: null,
      darkClassChanges: [],
    };
    window.c3ThemeObservation = observation;

    const observer = new MutationObserver((records) => {
      const root = document.documentElement;
      if (root === null) {
        return;
      }
      if (observation.bodyCreatedHasDark === null && document.body !== null) {
        observation.bodyCreatedHasDark = root.classList.contains('dark');
      }
      for (const record of records) {
        if (record.type === 'attributes' && record.target === root) {
          observation.darkClassChanges.push(root.classList.contains('dark'));
        }
      }
    });
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });

    document.addEventListener('DOMContentLoaded', () => {
      const root = document.documentElement;
      const bodyStyle = window.getComputedStyle(document.body);
      observation.bodyCreatedHasDark ??= root.classList.contains('dark');
      observation.domContentLoadedHasDark = root.classList.contains('dark');
      observation.domContentLoadedBackground = bodyStyle.backgroundColor;
      observation.domContentLoadedColorScheme = bodyStyle.colorScheme;
      window.requestAnimationFrame(() => {
        const paintStyle = window.getComputedStyle(document.body);
        observation.firstPaintHasDark = root.classList.contains('dark');
        observation.firstPaintBackground = paintStyle.backgroundColor;
        observation.firstPaintColorScheme = paintStyle.colorScheme;
      });
    });
  });
}

async function readThemeObservation(page: Page): Promise<ThemeObservation> {
  await page.waitForFunction(
    () =>
      window.c3ThemeObservation?.domContentLoadedHasDark !== null &&
      window.c3ThemeObservation?.firstPaintHasDark !== null,
  );
  return page.evaluate(() => {
    const observation = window.c3ThemeObservation;
    if (observation === undefined) {
      throw new Error('Theme observation was not installed');
    }
    return observation;
  });
}

const DARK_BG = /^(?:rgb\(10, 10, 10\)|oklch\(0\.145 0 0\))$/;
const LIGHT_BG = /^(?:rgb\(255, 255, 255\)|oklch\(1 0 0\))$/;

test('dark mode follows the system and never flashes on load', async ({ openDevice }) => {
  const page = await openDevice({ colorScheme: 'dark' });
  const problems = pageProblems(page);
  await watchInitialTheme(page);

  await page.goto('/notes');
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();

  const initial = await readThemeObservation(page);
  expect(initial.bodyCreatedHasDark).toBe(true);
  expect(initial.domContentLoadedHasDark).toBe(true);
  expect(initial.firstPaintHasDark).toBe(true);
  expect(initial.domContentLoadedColorScheme).toBe('dark');
  expect(initial.firstPaintColorScheme).toBe('dark');
  expect(initial.domContentLoadedBackground).toMatch(DARK_BG);
  expect(initial.firstPaintBackground).toMatch(DARK_BG);
  expect(initial.darkClassChanges).not.toContain(false);
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  await expect(
    page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'System' }),
  ).toHaveAttribute('aria-pressed', 'true');

  // Following the system reacts live without a reload when OS color scheme changes.
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);

  expect(problems).toEqual([]);
});

test('a theme override persists across reloads without flashing', async ({ openDevice }) => {
  // Override light system to dark, then reload and verify zero light flash.
  const lightSystem = await openDevice({ colorScheme: 'light' });
  const lightProblems = pageProblems(lightSystem);
  await watchInitialTheme(lightSystem);

  await lightSystem.goto('/notes');
  const lightInitial = await readThemeObservation(lightSystem);
  expect(lightInitial.bodyCreatedHasDark).toBe(false);
  expect(lightInitial.domContentLoadedHasDark).toBe(false);
  expect(lightInitial.firstPaintHasDark).toBe(false);
  expect(lightInitial.firstPaintColorScheme).toBe('light');
  expect(lightInitial.firstPaintBackground).toMatch(LIGHT_BG);
  expect(lightInitial.darkClassChanges).not.toContain(true);

  const themeGroup = lightSystem.getByRole('group', { name: 'Theme' });
  await themeGroup.getByRole('button', { name: 'Dark' }).click();
  await expect(lightSystem.locator('html')).toHaveClass(/\bdark\b/);
  await expect(themeGroup.getByRole('button', { name: 'Dark' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await lightSystem.reload();
  await expect(lightSystem.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  const darkReload = await readThemeObservation(lightSystem);
  expect(darkReload.bodyCreatedHasDark).toBe(true);
  expect(darkReload.domContentLoadedHasDark).toBe(true);
  expect(darkReload.firstPaintHasDark).toBe(true);
  expect(darkReload.domContentLoadedColorScheme).toBe('dark');
  expect(darkReload.firstPaintColorScheme).toBe('dark');
  expect(darkReload.domContentLoadedBackground).toMatch(DARK_BG);
  expect(darkReload.firstPaintBackground).toMatch(DARK_BG);
  expect(darkReload.darkClassChanges).not.toContain(false);
  await expect(themeGroup.getByRole('button', { name: 'Dark' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(lightProblems).toEqual([]);

  // Override dark system to light, reload without dark flash, then return to System.
  const darkSystem = await openDevice({ colorScheme: 'dark' });
  const darkProblems = pageProblems(darkSystem);
  await watchInitialTheme(darkSystem);

  await darkSystem.goto('/notes');
  const darkGroup = darkSystem.getByRole('group', { name: 'Theme' });
  await darkGroup.getByRole('button', { name: 'Light' }).click();
  await expect(darkSystem.locator('html')).not.toHaveClass(/\bdark\b/);

  await darkSystem.reload();
  await expect(darkSystem.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  const lightReload = await readThemeObservation(darkSystem);
  expect(lightReload.bodyCreatedHasDark).toBe(false);
  expect(lightReload.domContentLoadedHasDark).toBe(false);
  expect(lightReload.firstPaintHasDark).toBe(false);
  expect(lightReload.domContentLoadedColorScheme).toBe('light');
  expect(lightReload.firstPaintColorScheme).toBe('light');
  expect(lightReload.domContentLoadedBackground).toMatch(LIGHT_BG);
  expect(lightReload.firstPaintBackground).toMatch(LIGHT_BG);
  expect(lightReload.darkClassChanges).not.toContain(true);

  await darkGroup.getByRole('button', { name: 'System' }).click();
  await expect(darkSystem.locator('html')).toHaveClass(/\bdark\b/);
  expect(darkProblems).toEqual([]);
});

test('theme controls appear in Vietnamese on /vi routes', async ({ openDevice }) => {
  const page = await openDevice({ colorScheme: 'light' });
  await page.goto('/vi/notes');

  const group = page.getByRole('group', { name: 'Giao diện' });
  await expect(group.getByRole('button', { name: 'Hệ thống' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await group.getByRole('button', { name: 'Tối' }).click();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
});
