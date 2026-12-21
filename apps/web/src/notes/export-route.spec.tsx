import { handleExportNotesCsv, handleGetNote, handleListNotes } from '@c3/api-contract/msw';
import { aNote, aNotePage, test } from '@c3/web-data-access/testing';
import { expect } from 'vitest';

import { renderApp } from '../testing/render-app';

test('composes the Note Export feature on the Notes page', async ({ api }) => {
  const note = aNote({ title: 'Groceries', body: 'Milk and eggs' });
  api.use(
    handleListNotes({ body: aNotePage([note]) }),
    handleExportNotesCsv(
      () =>
        new Response(
          `id,owner_id,title,body,version,created_at,updated_at\n${note.id},${note.owner_id},Groceries,Milk and eggs,1,${note.created_at},${note.updated_at}\n`,
          {
            status: 200,
            headers: { 'Content-Type': 'text/csv; charset=utf-8' },
          },
        ),
    ),
    handleGetNote({ body: note }),
  );

  const screen = await renderApp('/notes');

  await expect.element(screen.getByRole('heading', { name: 'Notes' })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Export CSV' })).toBeVisible();
  await screen.getByRole('button', { name: 'Export CSV' }).click();
  await expect.element(screen.getByText(/Note Export downloaded \(1 Note,/)).toBeVisible();
});

test('renders the Note Export button in Vietnamese at /vi/notes', async ({ api }) => {
  api.use(handleListNotes({ body: aNotePage([]) }));

  const screen = await renderApp('/vi/notes');

  await expect.element(screen.getByRole('heading', { name: 'Ghi chú' })).toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Xuất CSV' })).toBeVisible();
});
