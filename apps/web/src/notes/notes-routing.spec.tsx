import {
  handleCreateNote,
  handleGetNote,
  handleListNoteAttachments,
  handleListNotes,
  problemResponse,
} from '@c3/api-contract/msw';
import { zCreateNoteBody } from '@c3/api-contract/zod';
import { anAttachment, aNote, aNotePage, test } from '@c3/web-data-access/testing';
import { onlineManager } from '@tanstack/react-query';
import { delay, HttpResponse } from 'msw';
import { afterEach, expect } from 'vitest';

import { type AppRouter, DEFAULT_PENDING_MS } from '../app-router';
import { renderApp } from '../testing/render-app';

const EXISTING_ID = '550e8400-e29b-41d4-a716-446655440000';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';
const SYNCED_NOTE_ID = '770e8400-e29b-41d4-a716-446655440000';

afterEach(() => {
  onlineManager.setOnline(true);
  window.localStorage.clear();
});

test('invalid search params fall back to defaults', async ({ api }) => {
  api.use(
    handleListNotes({
      body: aNotePage([
        aNote({ title: 'Older note', created_at: '2026-01-01T09:00:00.000Z' }),
        aNote({ title: 'Newer note', created_at: '2026-01-02T09:00:00.000Z' }),
      ]),
    }),
  );

  const screen = await renderApp('/notes?sort=not-a-valid-sort');

  const items = screen.getByRole('listitem');
  await expect.element(items).toHaveLength(2);
  await expect.element(items.first()).toMatchTextContent(/Newer note/);
  await expect.element(screen.getByLabelText('Sort Notes')).toHaveValue('newest');
});

test('a missing Note shows the router not-found page', async ({ api }) => {
  api.use(
    handleGetNote(() =>
      problemResponse({ title: 'Not Found', status: 404, detail: 'note not found' }),
    ),
  );

  const missingScreen = await renderApp(`/notes/${MISSING_ID}`);
  await expect.element(missingScreen.getByRole('alert')).toMatchTextContent(/Page not found/);
  await expect
    .element(missingScreen.getByRole('link', { name: 'Go to your Notes' }))
    .toHaveAttribute('href', '/notes');
  await missingScreen.unmount();

  const invalidIdScreen = await renderApp('/notes/not-a-uuid');
  await expect.element(invalidIdScreen.getByRole('alert')).toMatchTextContent(/Page not found/);
});

test('a server failure on a Note page shows the error page with its request id', async ({
  api,
}) => {
  api.use(
    handleGetNote(() =>
      problemResponse(
        { title: 'Down', status: 503, detail: 'database unreachable' },
        { 'X-Request-Id': 'req-note-503' },
      ),
    ),
  );

  const screen = await renderApp(`/notes/${EXISTING_ID}`);

  await expect
    .element(screen.getByRole('alert'))
    .toMatchTextContent(/Something went wrong on our side/);
  await expect.element(screen.getByText('Request id: req-note-503')).toBeVisible();
});

test('pending UI does not flash for fast responses', async ({ api }) => {
  const fastNote = aNote({ id: EXISTING_ID, title: 'Fast note', body: 'Loaded right away' });
  const slowId = '660e8400-e29b-41d4-a716-446655440000';
  const slowNote = aNote({ id: slowId, title: 'Slow note', body: 'Took a moment' });

  let releaseSlow: (() => void) | undefined;
  const slowGate = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });

  api.use(
    handleListNotes({ body: aNotePage([fastNote, slowNote]) }),
    handleListNoteAttachments({ body: { items: [] } }),
    handleGetNote(async ({ params }) => {
      if (params.id === EXISTING_ID) {
        await delay(10);
        return HttpResponse.json(fastNote);
      }
      await slowGate;
      return HttpResponse.json(slowNote);
    }),
  );

  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('heading', { name: 'Fast note' })).toBeVisible();

  let sawPendingDuringFastNav = false;
  const observer = new MutationObserver(() => {
    if (document.querySelector('[aria-label="Loading Note…"]') !== null) {
      sawPendingDuringFastNav = true;
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  await screen.getByRole('link', { name: /Fast note/ }).click();
  await expect.element(screen.getByRole('heading', { name: 'Fast note' })).toBeVisible();
  observer.disconnect();
  expect(sawPendingDuringFastNav).toBe(false);

  await screen.getByRole('link', { name: 'Back to Notes' }).click();
  await expect.element(screen.getByRole('heading', { name: 'Slow note' })).toBeVisible();

  await screen.getByRole('link', { name: /Slow note/ }).click();
  await new Promise((resolve) => setTimeout(resolve, DEFAULT_PENDING_MS + 80));
  await expect.element(screen.getByRole('status', { name: 'Loading Note…' })).toBeVisible();

  releaseSlow?.();
  await expect.element(screen.getByRole('heading', { name: 'Slow note' })).toBeVisible();
});

test('a Vietnamese Note page stays in Vietnamese', async ({ api }) => {
  api.use(
    handleGetNote({
      body: aNote({
        id: EXISTING_ID,
        title: 'Danh sách mua sắm',
        body: 'Sữa và trứng',
        version: 2,
      }),
    }),
    handleListNoteAttachments({
      body: {
        items: [
          anAttachment({
            note_id: EXISTING_ID,
            filename: 'hoa-don.pdf',
            content_type: 'application/pdf',
          }),
        ],
      },
    }),
  );

  const screen = await renderApp(`/vi/notes/${EXISTING_ID}`);

  await expect.element(screen.getByRole('heading', { name: 'Danh sách mua sắm' })).toBeVisible();
  await expect.element(screen.getByText('Phiên bản 2')).toBeVisible();
  await expect.element(screen.getByRole('heading', { name: 'Tệp đính kèm' })).toBeVisible();
  await expect.element(screen.getByText('hoa-don.pdf')).toBeVisible();
  await expect
    .element(screen.getByRole('link', { name: 'Quay lại danh sách ghi chú' }))
    .toHaveAttribute('href', '/vi/notes');
});

test('an Unsynced Note route loads from cache and updates the URL in place when synced', async ({
  api,
}) => {
  const requestedNoteIds: string[] = [];
  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleListNoteAttachments({ body: { items: [] } }),
    handleGetNote(({ params }) => {
      if (params.id === 'events') {
        return undefined;
      }
      requestedNoteIds.push(params.id);
      return HttpResponse.json(aNote({ id: SYNCED_NOTE_ID, title: 'Synced offline note' }));
    }),
    handleCreateNote(async ({ request }) => {
      const payload = zCreateNoteBody.parse(await request.json());
      return HttpResponse.json(
        aNote({ id: SYNCED_NOTE_ID, title: payload.title, body: payload.body ?? '', version: 1 }),
        { status: 201 },
      );
    }),
  );

  let router: AppRouter | undefined;
  const screen = await renderApp('/notes', {
    onRouter: (instance) => {
      router = instance;
    },
  });
  await expect.element(screen.getByText('No Notes yet')).toBeVisible();

  // Go offline, create an Unsynced Note, and navigate into its temporary URL.
  onlineManager.setOnline(false);
  await screen.getByLabelText('Title').fill('Synced offline note');
  await screen.getByLabelText('Body').fill('Written on the train');
  await screen.getByRole('button', { name: 'Save Note' }).click();

  await screen.getByRole('link', { name: /Synced offline note/u }).click();
  await expect
    .element(screen.getByRole('heading', { level: 1, name: 'Synced offline note' }))
    .toBeVisible();
  await expect.element(screen.getByText('Unsynced Note')).toBeVisible();
  expect(router?.state.location.pathname).toMatch(/^\/notes\/temp-[\da-f-]+$/u);
  expect(requestedNoteIds).toEqual([]);

  // Reconnect: the URL updates in place to the real API UUID without moving the Owner off the page.
  onlineManager.setOnline(true);
  await expect.poll(() => router?.state.location.pathname).toBe(`/notes/${SYNCED_NOTE_ID}`);
  await expect.element(screen.getByText('Unsynced Note')).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole('heading', { level: 1, name: 'Synced offline note' }))
    .toBeVisible();
});
