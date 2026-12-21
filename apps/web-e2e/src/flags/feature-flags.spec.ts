import { randomUUID } from 'node:crypto';

import { createClient, createConfig, enqueueNoteImport, getNoteImportJob } from '@c3/api-contract';

import { expect, pageProblems, seedNotes, test } from '../harness';
import { startApi } from '../stack/api';
import { startWeb } from '../stack/web';

test('note-import flag enables Note Import on web and API when on', async ({ page, owner }) => {
  const problems = pageProblems(page);
  await seedNotes(owner, [{ title: 'Existing note' }]);

  await page.goto('/notes');
  await expect(page.getByRole('heading', { name: 'Existing note' })).toBeVisible();
  const importLink = page.getByRole('link', { name: 'Import Notes' });
  await expect(importLink).toBeVisible();

  await importLink.click();
  await expect(page).toHaveURL('/notes/import');
  await expect(page.getByRole('heading', { name: 'Import Notes' })).toBeVisible();

  const { response } = await enqueueNoteImport({
    client: owner.api,
    body: { items: [{ title: 'Flagged import note', body: 'Enabled state' }] },
  });
  expect(response?.status).toBe(202);
  expect(problems).toEqual([]);
});

test('note-import flag hides UI, returns 404 on /notes/import and disables API import endpoints when off', async ({
  openDevice,
  owner,
  stack,
}) => {
  await seedNotes(owner, [{ title: 'Visible note' }]);

  const disabledApi = await startApi({
    name: 'api-flags-off',
    databaseUrl: stack.databaseUrl,
    jwtSecret: stack.jwtSecret,
    env: { FEATURE_FLAGS: 'note-import=false' },
  });

  try {
    const disabledWeb = await startWeb({
      name: 'web-flags-off',
      apiUrl: disabledApi.address,
      jwtSecret: stack.jwtSecret,
      env: { PUBLIC_FEATURE_FLAGS: 'note-import=false' },
    });

    try {
      const page = await openDevice({ baseURL: disabledWeb.address, owner });
      const problems = pageProblems(page);

      // Notes page still works in English and Vietnamese, with the Import Notes link hidden.
      await page.goto('/notes');
      await expect(page.getByRole('heading', { name: 'Visible note' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Import Notes' })).toHaveCount(0);

      await page.goto('/vi/notes');
      await expect(page.getByRole('heading', { name: 'Visible note' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Nhập ghi chú' })).toHaveCount(0);
      expect(problems).toEqual([]);

      // Direct SSR navigation to /notes/import returns 404 with localized Not Found UI.
      const enImportResponse = await page.goto('/notes/import');
      expect(enImportResponse?.status()).toBe(404);
      await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();

      const viImportResponse = await page.goto('/vi/notes/import');
      expect(viImportResponse?.status()).toBe(404);
      await expect(page.getByRole('heading', { name: 'Không tìm thấy trang' })).toBeVisible();

      // API import endpoints return 404 Problem Details when FEATURE_FLAGS disables note-import.
      const disabledApiClient = createClient(
        createConfig({ baseUrl: disabledApi.address, auth: owner.token }),
      );

      const postResult = await enqueueNoteImport({
        client: disabledApiClient,
        body: { items: [{ title: 'Should be rejected' }] },
      });
      expect(postResult.response?.status).toBe(404);
      expect(postResult.response?.headers.get('content-type')).toContain(
        'application/problem+json',
      );

      const getResult = await getNoteImportJob({
        client: disabledApiClient,
        path: { id: randomUUID() },
      });
      expect(getResult.response?.status).toBe(404);
      expect(getResult.response?.headers.get('content-type')).toContain('application/problem+json');

      expect(problems.filter((message) => !message.includes('status of 404'))).toEqual([]);
    } finally {
      await disabledWeb.stop();
    }
  } finally {
    await disabledApi.stop();
  }
});
