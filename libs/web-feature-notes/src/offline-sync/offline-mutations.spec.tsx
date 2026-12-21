import type { NoteResponseDto } from '@c3/api-contract';
import {
  handleCreateNote,
  handleDeleteNote,
  handleGetNote,
  handleListNotes,
  handleUpdateNote,
  problemResponse,
} from '@c3/api-contract/msw';
import { zCreateNoteBody, zUpdateNoteBody } from '@c3/api-contract/zod';
import { isTemporaryNoteId } from '@c3/web-data-access/offline-sync';
import { aNote, aNotePage, renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { onlineManager } from '@tanstack/react-query';
import { HttpResponse } from 'msw';
import { useState } from 'react';
import { afterEach, expect, vi } from 'vitest';

import { CreateNoteForm } from '../create-note/create-note-form';
import { clearNoteDraft, NEW_NOTE_DRAFT_KEY } from '../create-note/note-draft';
import { NoteDetail } from '../note-detail/note-detail';
import { NoteList } from '../note-list/note-list';

import { OfflineSyncConflictHost } from './offline-sync-conflict-host';

const EXISTING_ID = '550e8400-e29b-41d4-a716-446655440010';
const SYNCED_ID = '660e8400-e29b-41d4-a716-446655440020';

function ConflictHostAppShell() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  return (
    <>
      {selectedId !== null ? (
        <>
          <button
            type="button"
            onClick={() => {
              setSelectedId(null);
            }}
          >
            Go back
          </button>
          <NoteDetail noteId={selectedId} />
        </>
      ) : (
        <NoteList
          renderNoteLink={(item: NoteResponseDto, children) => (
            <button
              type="button"
              onClick={() => {
                setSelectedId(item.id);
              }}
            >
              {children}
            </button>
          )}
        />
      )}
      <OfflineSyncConflictHost />
    </>
  );
}

function UnsyncedDeleteWorkspace() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  return (
    <>
      <CreateNoteForm />
      <NoteList
        renderNoteLink={(item: NoteResponseDto, children) => (
          <button
            type="button"
            onClick={() => {
              setSelectedId(item.id);
            }}
          >
            {children}
          </button>
        )}
      />
      {selectedId !== null ? (
        <NoteDetail
          key={selectedId}
          noteId={selectedId}
          onDeleted={() => {
            setSelectedId(null);
          }}
        />
      ) : null}
    </>
  );
}

afterEach(() => {
  onlineManager.setOnline(true);
  clearNoteDraft(NEW_NOTE_DRAFT_KEY);
  window.localStorage.clear();
  setTestLocale('en');
});

test('creates an Unsynced Note offline with a temporary id and visible label, merges pre-sync edits into the pending create, and swaps to the API id on reconnect', async ({
  api,
}) => {
  const createdRequests: { title: string; body: string | undefined; key: string | null }[] = [];
  let patchRequests = 0;

  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleCreateNote(async ({ request }) => {
      const parsed = zCreateNoteBody.parse(await request.json());
      createdRequests.push({
        title: parsed.title,
        body: parsed.body,
        key: request.headers.get('idempotency-key'),
      });
      return HttpResponse.json(
        aNote({ id: SYNCED_ID, title: parsed.title, body: parsed.body ?? '', version: 1 }),
        { status: 201 },
      );
    }),
    handleUpdateNote(() => {
      patchRequests += 1;
      return HttpResponse.json(aNote());
    }),
  );

  const syncedIds: string[] = [];

  function Workspace() {
    const [selectedId, setSelectedId] = useState<string | null>(null);
    return (
      <>
        <CreateNoteForm />
        <NoteList
          renderNoteLink={(note, children) => (
            <button
              type="button"
              onClick={() => {
                setSelectedId(note.id);
              }}
            >
              {children}
            </button>
          )}
        />
        {selectedId !== null ? (
          <NoteDetail
            key={selectedId}
            noteId={selectedId}
            onSyncedNoteId={(realId) => {
              syncedIds.push(realId);
              setSelectedId(realId);
            }}
          />
        ) : null}
      </>
    );
  }

  const screen = await renderWithApi(<Workspace />);
  await expect.element(screen.getByText('No Notes yet')).toBeVisible();

  // Go offline and create an Unsynced Note.
  onlineManager.setOnline(false);
  await screen.getByLabelText('Title').fill('Flight notes');
  await screen.getByLabelText('Body').fill('Window seat');
  await screen.getByRole('button', { name: 'Save Note' }).click();

  // Form resets immediately and Unsynced Note appears with a visible label.
  await expect.element(screen.getByLabelText('Title')).toHaveValue('');
  await expect.element(screen.getByRole('heading', { name: 'Flight notes' })).toBeVisible();
  await expect.element(screen.getByText('Unsynced Note')).toBeVisible();
  expect(createdRequests).toHaveLength(0);

  // Open the Unsynced Note and edit it before sync.
  await screen.getByRole('button', { name: /Flight notes/u }).click();
  await expect
    .element(screen.getByRole('heading', { level: 1, name: 'Flight notes' }))
    .toBeVisible();

  await screen.getByRole('button', { name: 'Edit' }).click();
  const editSection = screen.getByRole('region', { name: 'Edit Note' });
  await editSection.getByLabelText('Title').fill('Flight notes (revised)');
  await editSection.getByLabelText('Body').fill('Window seat and aisle snack');
  await editSection.getByRole('button', { name: 'Save changes' }).click();

  await expect
    .element(screen.getByRole('heading', { level: 1, name: 'Flight notes (revised)' }))
    .toBeVisible();
  expect(createdRequests).toHaveLength(0);
  expect(patchRequests).toBe(0);

  // Reconnect: one POST runs with the merged title/body and Idempotency-Key; URL id swaps in place.
  onlineManager.setOnline(true);

  await expect.poll(() => createdRequests.length).toBe(1);
  expect(createdRequests[0]?.title).toBe('Flight notes (revised)');
  expect(createdRequests[0]?.body).toBe('Window seat and aisle snack');
  expect(createdRequests[0]?.key).toMatch(/^[\w-]{36}$/u);
  expect(patchRequests).toBe(0);

  await expect.poll(() => syncedIds).toEqual([SYNCED_ID]);
  expect(isTemporaryNoteId(SYNCED_ID)).toBe(false);
  await expect.element(screen.getByText('Unsynced Note')).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole('heading', { level: 1, name: 'Flight notes (revised)' }))
    .toBeVisible();
});

test('replays an offline edit with the Note Version it started from and opens the Edit Conflict dialog on 412', async ({
  api,
}) => {
  const version1 = aNote({
    id: EXISTING_ID,
    title: 'Trip plan',
    body: 'Book train',
    version: 1,
  });
  const version2 = aNote({
    id: EXISTING_ID,
    title: 'Trip plan (other device)',
    body: 'Book train and hotel',
    version: 2,
  });

  let getCalls = 0;
  const sentIfMatches: (string | null)[] = [];

  api.use(
    handleListNotes({ body: aNotePage([version1]) }),
    handleGetNote(() => {
      getCalls += 1;
      return HttpResponse.json(getCalls === 1 ? version1 : version2);
    }),
    handleUpdateNote(async ({ request }) => {
      const ifMatch = request.headers.get('if-match');
      sentIfMatches.push(ifMatch);
      if (ifMatch === '"1"') {
        return problemResponse({
          title: 'Precondition Failed',
          status: 412,
          detail: 'ETag mismatch',
        });
      }
      const parsed = zUpdateNoteBody.parse(await request.json());
      return HttpResponse.json(
        aNote({
          ...version2,
          title: parsed.title ?? version2.title,
          body: parsed.body ?? version2.body,
          version: 3,
        }),
      );
    }),
  );

  const screen = await renderWithApi(<NoteDetail noteId={EXISTING_ID} />);
  await expect.element(screen.getByRole('heading', { name: 'Trip plan' })).toBeVisible();

  // Go offline, edit the Note, and save -> queued with If-Match: "1".
  onlineManager.setOnline(false);
  await screen.getByRole('button', { name: 'Edit' }).click();
  await screen.getByLabelText('Title').fill('Trip plan (offline)');
  await screen.getByLabelText('Body').fill('Book train and museum');
  await screen.getByRole('button', { name: 'Save changes' }).click();

  await expect.element(screen.getByRole('heading', { name: 'Trip plan (offline)' })).toBeVisible();
  await expect.element(screen.getByText('Pending sync')).toBeVisible();
  expect(sentIfMatches).toEqual([]);

  // Come back online -> replays If-Match: "1" -> 412 opens the Edit Conflict dialog.
  onlineManager.setOnline(true);

  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByRole('heading', { name: 'Edit Conflict' })).toBeVisible();
  expect(sentIfMatches).toEqual(['"1"']);

  // Load newest Version keeps the offline Draft visible alongside without auto-merging.
  await dialog.getByRole('button', { name: 'Load newest Version' }).click();
  await expect.element(screen.getByLabelText('Title')).toHaveValue('Trip plan (other device)');
  await expect.element(screen.getByLabelText('Body')).toHaveValue('Book train and hotel');
  await expect
    .element(screen.getByRole('heading', { name: 'Your Draft (from Version 1)' }))
    .toBeVisible();
  await expect.element(screen.getByText('Trip plan (offline)')).toBeVisible();
  await expect.element(screen.getByText('Book train and museum')).toBeVisible();
});

test('surfaces an offline Edit Conflict through OfflineSyncConflictHost when away from the Note page', async ({
  api,
}) => {
  let serverNote = aNote({ id: EXISTING_ID, title: 'Menu', body: 'Soup', version: 1 });
  const sentIfMatches: (string | null)[] = [];

  api.use(
    handleListNotes(() => HttpResponse.json(aNotePage([serverNote]))),
    handleGetNote(() => HttpResponse.json(serverNote)),
    handleUpdateNote(async ({ request }) => {
      const ifMatch = request.headers.get('if-match');
      sentIfMatches.push(ifMatch);
      if (ifMatch !== '*') {
        return problemResponse({
          title: 'Precondition Failed',
          status: 412,
          detail: 'ETag mismatch',
        });
      }
      const parsed = zUpdateNoteBody.parse(await request.json());
      serverNote = aNote({
        ...serverNote,
        title: parsed.title ?? serverNote.title,
        body: parsed.body ?? serverNote.body,
        version: 3,
      });
      return HttpResponse.json(serverNote);
    }),
  );

  const screen = await renderWithApi(<ConflictHostAppShell />);
  await expect.element(screen.getByRole('heading', { name: 'Menu' })).toBeVisible();
  await screen.getByRole('button', { name: /Menu/u }).click();
  await expect.element(screen.getByRole('heading', { level: 1, name: 'Menu' })).toBeVisible();

  // Edit offline, then leave the Note page before reconnecting.
  onlineManager.setOnline(false);
  await screen.getByRole('button', { name: 'Edit' }).click();
  await screen.getByLabelText('Title').fill('Menu (offline override)');
  await screen.getByRole('button', { name: 'Save changes' }).click();
  await screen.getByRole('button', { name: 'Go back' }).click();
  await expect.element(screen.getByText('Pending sync')).toBeVisible();

  // Reconnect while on the list page -> global host opens Edit Conflict dialog.
  onlineManager.setOnline(true);
  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog.getByRole('heading', { name: 'Edit Conflict' })).toBeVisible();

  // Confirm Overwrite sends If-Match: *.
  await dialog.getByRole('button', { name: 'Overwrite' }).click();
  await dialog.getByRole('button', { name: 'Confirm Overwrite' }).click();

  await expect.element(dialog).not.toBeInTheDocument();
  await expect.poll(() => sentIfMatches).toEqual(['"1"', '*']);
  await expect
    .element(screen.getByRole('heading', { name: 'Menu (offline override)' }))
    .toBeVisible();
});

test('treats 404 as success when deleting a Note offline and cancels pending create when deleting an Unsynced Note', async ({
  api,
}) => {
  const note = aNote({ id: EXISTING_ID, title: 'Already gone', body: 'Old text' });
  let deleteCalls = 0;
  let createCalls = 0;
  const onDeleted = vi.fn<() => void>();

  api.use(
    handleListNotes({ body: aNotePage([note]) }),
    handleGetNote({ body: note }),
    handleDeleteNote(() => {
      deleteCalls += 1;
      return problemResponse({ title: 'Not Found', status: 404, detail: 'already gone' });
    }),
    handleCreateNote(() => {
      createCalls += 1;
      return HttpResponse.json(aNote(), { status: 201 });
    }),
  );

  // Part 1: Offline delete of an existing Note where server returns 404 on reconnect.
  const firstScreen = await renderWithApi(
    <NoteDetail noteId={EXISTING_ID} onDeleted={onDeleted} />,
  );
  await expect.element(firstScreen.getByRole('heading', { name: 'Already gone' })).toBeVisible();

  onlineManager.setOnline(false);
  await firstScreen.getByRole('button', { name: 'Delete' }).click();
  await firstScreen.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();

  await expect.poll(() => onDeleted.mock.calls.length).toBe(1);
  expect(deleteCalls).toBe(0);

  onlineManager.setOnline(true);
  await expect.poll(() => deleteCalls).toBe(1);
  await firstScreen.unmount();

  // Part 2: Creating and deleting an Unsynced Note while offline sends zero requests on reconnect.
  const secondScreen = await renderWithApi(<UnsyncedDeleteWorkspace />);
  await expect.element(secondScreen.getByRole('heading', { name: 'Already gone' })).toBeVisible();

  onlineManager.setOnline(false);
  await secondScreen.getByLabelText('Title').fill('Scratch offline note');
  await secondScreen.getByRole('button', { name: 'Save Note' }).click();
  await secondScreen.getByRole('button', { name: /Scratch offline note/u }).click();

  await secondScreen.getByRole('button', { name: 'Delete' }).click();
  await secondScreen.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();

  await expect
    .element(secondScreen.getByRole('heading', { name: 'Scratch offline note' }))
    .not.toBeInTheDocument();

  onlineManager.setOnline(true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(createCalls).toBe(0);
});

test('shows Unsynced Note and Pending sync labels in Vietnamese using glossary terms', async ({
  api,
}) => {
  setTestLocale('vi');
  const existing = aNote({ id: EXISTING_ID, title: 'Ghi chú có sẵn', body: 'Nội dung cũ' });

  api.use(handleListNotes({ body: aNotePage([existing]) }), handleGetNote({ body: existing }));

  const listScreen = await renderWithApi(
    <>
      <CreateNoteForm />
      <NoteList />
    </>,
  );

  onlineManager.setOnline(false);
  await listScreen.getByLabelText('Tiêu đề').fill('Ghi chú ngoại tuyến');
  await listScreen.getByRole('button', { name: 'Lưu ghi chú' }).click();

  await expect.element(listScreen.getByText('Ghi chú chưa đồng bộ')).toBeVisible();
  await listScreen.unmount();

  onlineManager.setOnline(true);
  const detailScreen = await renderWithApi(<NoteDetail noteId={EXISTING_ID} />);
  await expect.element(detailScreen.getByRole('heading', { name: 'Ghi chú có sẵn' })).toBeVisible();

  onlineManager.setOnline(false);
  await detailScreen.getByRole('button', { name: 'Chỉnh sửa' }).click();
  await detailScreen.getByLabelText('Tiêu đề').fill('Ghi chú đã sửa ngoại tuyến');
  await detailScreen.getByRole('button', { name: 'Lưu thay đổi' }).click();

  await expect.element(detailScreen.getByText('Đang chờ đồng bộ')).toBeVisible();
  await detailScreen.unmount();
});
