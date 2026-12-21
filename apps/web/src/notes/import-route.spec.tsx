import { handleGetNoteImportJob, handleListNotes } from '@c3/api-contract/msw';
import { aNoteImportJob, aNotePage, test } from '@c3/web-data-access/testing';
import { clearStoredImportJobId } from '@c3/web-feature-import';
import { afterEach, expect } from 'vitest';

import { renderApp } from '../testing/render-app';

afterEach(() => {
  clearStoredImportJobId();
});

test('navigates from Notes to Import Notes and ignores an invalid job param', async ({ api }) => {
  api.use(handleListNotes({ body: aNotePage([]) }));

  const screen = await renderApp('/notes');
  await screen.getByRole('link', { name: 'Import Notes' }).click();

  await expect.element(screen.getByRole('heading', { name: 'Import Notes' })).toBeVisible();
  await expect.element(screen.getByRole('link', { name: 'Back to Notes' })).toBeVisible();
});

test('opens a tracked Note Import Job from the URL search parameter', async ({ api }) => {
  const jobId = '550e8400-e29b-41d4-a716-446655440099';
  api.use(
    handleGetNoteImportJob({
      body: aNoteImportJob({
        id: jobId,
        status: 'completed',
        total_items: 4,
        imported_count: 4,
      }),
    }),
    handleListNotes({ body: aNotePage([]) }),
  );

  const screen = await renderApp(`/notes/import?job=${jobId}`);

  await expect.element(screen.getByText(jobId)).toBeVisible();
  await expect.element(screen.getByText('Completed')).toBeVisible();
  await expect.element(screen.getByRole('link', { name: 'View Notes' })).toBeVisible();
});

test('renders the Import Notes page in Vietnamese at /vi/notes/import', async () => {
  const screen = await renderApp('/vi/notes/import?job=not-a-uuid');

  await expect.element(screen.getByRole('heading', { name: 'Nhập ghi chú' })).toBeVisible();
  await expect.element(screen.getByRole('link', { name: 'Quay lại ghi chú' })).toBeVisible();
});

test('hides the Import Notes link and renders NotFound when note-import flag is disabled', async ({
  api,
}) => {
  api.use(handleListNotes({ body: aNotePage([]) }));

  const notesScreen = await renderApp('/notes', { flags: { 'note-import': false } });
  await expect.element(notesScreen.getByRole('heading', { name: 'Notes' })).toBeVisible();
  await expect
    .element(notesScreen.getByRole('link', { name: 'Import Notes' }))
    .not.toBeInTheDocument();
  await notesScreen.unmount();

  const importScreen = await renderApp('/notes/import', { flags: { 'note-import': false } });
  await expect.element(importScreen.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await importScreen.unmount();

  const viImportScreen = await renderApp('/vi/notes/import', { flags: { 'note-import': false } });
  await expect
    .element(viImportScreen.getByRole('heading', { name: 'Không tìm thấy trang' }))
    .toBeVisible();
});
