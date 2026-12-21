import { handleListNotes } from '@c3/api-contract/msw';
import { aNote, aNotePage, test } from '@c3/web-data-access/testing';
import { resetThemeState, setThemePreference } from '@c3/web-ui/theme';
import { expectNoA11yViolations } from '@c3/web-util/a11y';
import { afterEach, expect } from 'vitest';

import '../styles/app.css';
import { renderApp } from '../testing/render-app';

afterEach(() => {
  resetThemeState();
});

test.for(['light', 'dark'] as const)(
  'routes meet WCAG 2.2 AA in %s mode',
  async (mode, { api }) => {
    setThemePreference(mode);
    api.use(
      handleListNotes({
        body: aNotePage([aNote({ title: 'Groceries', body: 'Milk and eggs' })]),
      }),
    );

    const notes = await renderApp('/notes');
    await expect.element(notes.getByRole('heading', { name: 'Groceries' })).toBeVisible();
    await expectNoA11yViolations(notes.container);
    await notes.unmount();

    const importPage = await renderApp('/notes/import');
    await expect.element(importPage.getByRole('heading', { name: 'Import Notes' })).toBeVisible();
    await expectNoA11yViolations(importPage.container);
    await importPage.unmount();

    const signIn = await renderApp('/sign-in', { signedIn: false });
    await expect.element(signIn.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();
    await expectNoA11yViolations(signIn.container);
    await signIn.unmount();

    const notFound = await renderApp('/nope');
    await expect.element(notFound.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expectNoA11yViolations(notFound.container);
  },
);

test('the header theme switcher overrides the theme in place without accessibility violations', async ({
  api,
}) => {
  api.use(handleListNotes({ body: aNotePage([]) }));
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();

  const group = screen.getByRole('group', { name: 'Theme' });
  await group.getByRole('button', { name: 'Dark' }).click();
  expect(document.documentElement.classList.contains('dark')).toBe(true);
  await expectNoA11yViolations(screen.container);

  await group.getByRole('button', { name: 'Light' }).click();
  expect(document.documentElement.classList.contains('dark')).toBe(false);
  await expectNoA11yViolations(screen.container);
});
