import { handleListNotes } from '@c3/api-contract/msw';
import { aNotePage, test } from '@c3/web-data-access/testing';
import { expect } from 'vitest';

import { renderApp } from '../testing/render-app';

const noNotes = handleListNotes({ body: aNotePage([]) });

test('each language links to this same page', async ({ api }) => {
  api.use(noNotes);
  const screen = await renderApp('/vi/notes?q=milk');
  const switcher = screen.getByRole('navigation', { name: 'Ngôn ngữ' });
  const english = switcher.getByRole('link', { name: 'English' });
  const vietnamese = switcher.getByRole('link', { name: 'Tiếng Việt' });

  await expect.element(english).toHaveAttribute('href', '/notes?q=milk');
  await expect.element(vietnamese).toHaveAttribute('href', '/vi/notes?q=milk');
  await expect.element(vietnamese).toHaveAttribute('aria-current', 'true');
  await expect.element(english).not.toHaveAttribute('aria-current');
});

test('a page that does not exist can still be read in the other language', async () => {
  const screen = await renderApp('/nope');
  await expect
    .element(screen.getByRole('link', { name: 'Tiếng Việt' }))
    .toHaveAttribute('href', '/vi/nope');
});
