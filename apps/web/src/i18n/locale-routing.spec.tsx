import { handleListNotes, problemResponse } from '@c3/api-contract/msw';
import { aNotePage, createTestClients, test } from '@c3/web-data-access/testing';
import { localeRewrite } from '@c3/web-i18n';
import { expect } from 'vitest';

import { createAppRouter } from '../app-router';
import { createTestAuthSession, renderApp } from '../testing/render-app';

const noNotes = handleListNotes({ body: aNotePage([]) });

test('a Vietnamese address shows the page in Vietnamese', async ({ api }) => {
  api.use(noNotes);
  const screen = await renderApp('/vi/notes');
  await expect.element(screen.getByRole('heading', { name: 'Ghi chú', exact: true })).toBeVisible();
  await expect.element(screen.getByText('Chưa có ghi chú nào')).toBeVisible();
});

test('a failure is told in Vietnamese', async ({ api }) => {
  api.use(
    handleListNotes(() =>
      problemResponse(
        { title: 'Down', status: 503, detail: 'no database' },
        { 'X-Request-Id': 'req-42' },
      ),
    ),
  );
  const screen = await renderApp('/vi/notes');
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/Hệ thống đang gặp sự cố/);
  await expect.element(screen.getByText('Mã yêu cầu: req-42')).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Thử lại' })).toBeVisible();
});

test('a link on a Vietnamese page stays in Vietnamese', async () => {
  const screen = await renderApp('/vi/nope');
  await expect
    .element(screen.getByRole('link', { name: 'Về trang ghi chú' }))
    .toHaveAttribute('href', '/vi/notes');
});

test('a locale we do not have shows the page in English', async ({ api }) => {
  api.use(noNotes);
  const screen = await renderApp('/fr/notes');
  await expect.element(screen.getByText('No Notes yet')).toBeVisible();
});

test('no route looks like a locale', () => {
  const { routesByPath } = createAppRouter({
    ...createTestClients(),
    auth: createTestAuthSession(),
  });
  const paths = Object.keys(routesByPath);
  expect(paths).toContain('/notes');
  for (const path of paths) {
    const url = new URL(path, 'http://web.test');
    expect(localeRewrite.input({ url }).pathname).toBe(url.pathname);
  }
});
