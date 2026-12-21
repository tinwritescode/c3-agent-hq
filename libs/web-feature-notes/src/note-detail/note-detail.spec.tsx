import type { NoteEventDto, NoteResponseDto } from '@c3/api-contract';
import {
  handleCreateNote,
  handleDeleteNote,
  handleGetNote,
  handleStreamNoteEvents,
  handleUpdateNote,
  problemResponse,
} from '@c3/api-contract/msw';
import { zUpdateNoteBody } from '@c3/api-contract/zod';
import { apiFailure } from '@c3/web-data-access/errors';
import { NoteEventsProvider } from '@c3/web-data-access/note-events';
import { API_URL, aNote, renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { HttpResponse } from 'msw';
import { afterEach, expect, vi } from 'vitest';

import { editNoteDraftKey } from './edit-note-draft';
import { NoteDetail } from './note-detail';
import { NoteDetailPending } from './note-detail-pending';

const NOTE_ID = '550e8400-e29b-41d4-a716-446655440000';
const NEW_NOTE_ID = '660e8400-e29b-41d4-a716-446655440000';

afterEach(() => {
  window.localStorage.clear();
  setTestLocale('en');
});

test("shows a Note's title, body and version", async ({ api }) => {
  api.use(
    handleGetNote({
      body: aNote({
        id: NOTE_ID,
        title: 'Packing list',
        body: 'Passport\nCharger',
        version: 3,
      }),
    }),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} />);

  await expect.element(screen.getByRole('heading', { name: 'Packing list' })).toBeVisible();
  await expect.element(screen.getByText('Version 3')).toBeVisible();
  await expect.element(screen.getByText(/Passport/)).toBeVisible();
});

test('says so when a Note has no body', async ({ api }) => {
  api.use(
    handleGetNote({
      body: aNote({
        id: NOTE_ID,
        title: 'Empty note',
        body: '',
      }),
    }),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} />);

  await expect.element(screen.getByRole('heading', { name: 'Empty note' })).toBeVisible();
  await expect.element(screen.getByText('This Note has no body yet.')).toBeVisible();
});

test('renders the loading state for a Note', async () => {
  const screen = await renderWithApi(<NoteDetailPending />);

  await expect.element(screen.getByRole('status', { name: 'Loading Note…' })).toBeVisible();
});

test("sends If-Match with the Note Version's strong ETag when saving an edit", async ({ api }) => {
  const initial = aNote({
    id: NOTE_ID,
    title: 'Packing list',
    body: 'Passport',
    version: 3,
  });
  let receivedIfMatch: string | null = null;
  let receivedBody: unknown;

  api.use(
    handleGetNote({ body: initial }),
    handleUpdateNote(async ({ request }) => {
      receivedIfMatch = request.headers.get('if-match');
      receivedBody = await request.json();
      return HttpResponse.json(
        aNote({
          ...initial,
          title: 'Packing list (updated)',
          body: 'Passport and adapter',
          version: 4,
        }),
        { headers: { ETag: '"4"' } },
      );
    }),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} />);
  await screen.getByRole('button', { name: 'Edit' }).click();

  await screen.getByLabelText('Title').fill('Packing list (updated)');
  await screen.getByLabelText('Body').fill('Passport and adapter');
  await screen.getByRole('button', { name: 'Save changes' }).click();

  await expect
    .element(screen.getByRole('heading', { name: 'Packing list (updated)' }))
    .toBeVisible();
  await expect.element(screen.getByText('Version 4')).toBeVisible();
  await expect.element(screen.getByText('Passport and adapter')).toBeVisible();
  expect(receivedIfMatch).toBe('"3"');
  expect(receivedBody).toEqual({
    title: 'Packing list (updated)',
    body: 'Passport and adapter',
  });
  expect(window.localStorage.getItem(editNoteDraftKey(NOTE_ID))).toBeNull();
});

test('412 opens the Edit Conflict dialog and loads the newest Version with the Draft kept alongside', async ({
  api,
}) => {
  const version1 = aNote({
    id: NOTE_ID,
    title: 'Trip plan',
    body: 'Book train',
    version: 1,
  });
  const version2 = aNote({
    id: NOTE_ID,
    title: 'Trip plan (from phone)',
    body: 'Book train and hotel',
    version: 2,
  });

  let getCount = 0;
  const sentIfMatches: (string | null)[] = [];

  api.use(
    handleGetNote(() => {
      getCount += 1;
      return HttpResponse.json(getCount === 1 ? version1 : version2, {
        headers: { ETag: getCount === 1 ? '"1"' : '"2"' },
      });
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
      const payload = zUpdateNoteBody.parse(await request.json());
      return HttpResponse.json(
        aNote({
          ...version2,
          title: payload.title ?? version2.title,
          body: payload.body ?? version2.body,
          version: 3,
        }),
        { headers: { ETag: '"3"' } },
      );
    }),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} />);
  await screen.getByRole('button', { name: 'Edit' }).click();

  await screen.getByLabelText('Title').fill('Trip plan (laptop draft)');
  await screen.getByLabelText('Body').fill('Book train and museum');
  await screen.getByRole('button', { name: 'Save changes' }).click();

  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByRole('heading', { name: 'Edit Conflict' })).toBeVisible();

  await dialog.getByRole('button', { name: 'Load newest Version' }).click();

  // Newest version is loaded in the editor, and the Draft stays visible alongside without auto-merging.
  await expect.element(screen.getByLabelText('Title')).toHaveValue('Trip plan (from phone)');
  await expect.element(screen.getByLabelText('Body')).toHaveValue('Book train and hotel');
  await expect
    .element(screen.getByRole('heading', { name: 'Your Draft (from Version 1)' }))
    .toBeVisible();
  await expect.element(screen.getByText('Trip plan (laptop draft)')).toBeVisible();
  await expect.element(screen.getByText('Book train and museum')).toBeVisible();

  // Saving after combining manually now sends If-Match: "2".
  await screen.getByLabelText('Body').fill('Book train, hotel and museum');
  await screen.getByRole('button', { name: 'Save changes' }).click();

  await expect.element(screen.getByText('Version 3')).toBeVisible();
  await expect.element(screen.getByText('Book train, hotel and museum')).toBeVisible();
  expect(sentIfMatches).toEqual(['"1"', '"2"']);
});

test('409 opens the Edit Conflict dialog and sends If-Match: * only after explicit Overwrite confirmation', async ({
  api,
}) => {
  const version1 = aNote({
    id: NOTE_ID,
    title: 'Groceries',
    body: 'Milk',
    version: 1,
  });
  const sentIfMatches: (string | null)[] = [];

  api.use(
    handleGetNote({ body: version1 }),
    handleUpdateNote(async ({ request }) => {
      const ifMatch = request.headers.get('if-match');
      sentIfMatches.push(ifMatch);
      if (ifMatch !== '*') {
        return problemResponse({
          title: 'Conflict',
          status: 409,
          detail: 'version mismatch',
        });
      }
      const payload = zUpdateNoteBody.parse(await request.json());
      return HttpResponse.json(
        aNote({
          ...version1,
          title: payload.title ?? version1.title,
          body: payload.body ?? version1.body,
          version: 3,
        }),
        { headers: { ETag: '"3"' } },
      );
    }),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} />);
  await screen.getByRole('button', { name: 'Edit' }).click();

  await screen.getByLabelText('Title').fill('Groceries (mine)');
  await screen.getByLabelText('Body').fill('Milk and coffee');
  await screen.getByRole('button', { name: 'Save changes' }).click();

  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByRole('heading', { name: 'Edit Conflict' })).toBeVisible();

  // First click asks for explicit confirmation without sending a request.
  await dialog.getByRole('button', { name: 'Overwrite' }).click();
  await expect.element(dialog.getByRole('heading', { name: 'Confirm Overwrite' })).toBeVisible();
  expect(sentIfMatches).toEqual(['"1"']);

  // Confirming sends If-Match: *.
  await dialog.getByRole('button', { name: 'Confirm Overwrite' }).click();

  await expect.element(screen.getByRole('heading', { name: 'Groceries (mine)' })).toBeVisible();
  await expect.element(screen.getByText('Version 3')).toBeVisible();
  await expect.element(screen.getByText('Milk and coffee')).toBeVisible();
  expect(sentIfMatches).toEqual(['"1"', '*']);
});

test('a 428 is reported through reportError and never shown as a user error', async ({ api }) => {
  const reported: unknown[] = [];
  api.use(
    handleGetNote({ body: aNote({ id: NOTE_ID, title: 'Private title', body: 'Private body' }) }),
    handleUpdateNote(() =>
      problemResponse(
        {
          title: 'Precondition Required',
          status: 428,
          detail: 'If-Match header is required for conditional updates',
        },
        { 'X-Request-Id': 'req-428-bug' },
      ),
    ),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} />, {
    reportError: (error) => {
      reported.push(error);
    },
  });

  await screen.getByRole('button', { name: 'Edit' }).click();
  await screen.getByLabelText('Title').fill('Private title edited');
  await screen.getByRole('button', { name: 'Save changes' }).click();

  await expect.poll(() => reported.length).toBe(1);
  expect(apiFailure(reported[0])).toMatchObject({
    kind: 'precondition-required',
    requestId: 'req-428-bug',
  });

  // Never opens the Edit Conflict dialog, never shows the API detail or blames the Owner, keeps Draft.
  await expect.element(screen.getByRole('alertdialog')).not.toBeInTheDocument();
  await expect.element(screen.getByText(/If-Match/)).not.toBeInTheDocument();
  await expect.element(screen.getByText(/Precondition/)).not.toBeInTheDocument();
  await expect.element(screen.getByLabelText('Title')).toHaveAttribute('aria-invalid', 'false');
  await expect.element(screen.getByLabelText('Title')).toHaveValue('Private title edited');
  await expect.element(screen.getByText('Request id: req-428-bug')).toBeVisible();
});

test('a 404 while saving lets the Owner save the Draft as a new Note', async ({ api }) => {
  const onSavedAsNewNote = vi.fn<(created: NoteResponseDto) => void>();
  let createdKey: string | null = null;
  let createdBody: unknown;

  api.use(
    handleGetNote({ body: aNote({ id: NOTE_ID, title: 'Original', body: 'Initial body' }) }),
    handleUpdateNote(() =>
      problemResponse({ title: 'Not Found', status: 404, detail: 'note not found' }),
    ),
    handleCreateNote(async ({ request }) => {
      createdKey = request.headers.get('idempotency-key');
      createdBody = await request.json();
      return HttpResponse.json(
        aNote({
          id: NEW_NOTE_ID,
          title: 'Saved elsewhere Draft',
          body: 'Keep this text',
          version: 1,
        }),
        { status: 201 },
      );
    }),
  );

  const screen = await renderWithApi(
    <NoteDetail noteId={NOTE_ID} onSavedAsNewNote={onSavedAsNewNote} />,
  );

  await screen.getByRole('button', { name: 'Edit' }).click();
  await screen.getByLabelText('Title').fill('Saved elsewhere Draft');
  await screen.getByLabelText('Body').fill('Keep this text');
  await screen.getByRole('button', { name: 'Save changes' }).click();

  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog).toBeVisible();
  await expect
    .element(dialog.getByRole('heading', { name: 'This Note was deleted' }))
    .toBeVisible();

  await dialog.getByRole('button', { name: 'Save Draft as new Note' }).click();

  await expect.poll(() => onSavedAsNewNote.mock.calls.length).toBe(1);
  expect(onSavedAsNewNote).toHaveBeenCalledWith(
    expect.objectContaining({ id: NEW_NOTE_ID, title: 'Saved elsewhere Draft' }),
  );
  expect(createdKey).toMatch(/^[\w-]{36}$/);
  expect(createdBody).toEqual({
    title: 'Saved elsewhere Draft',
    body: 'Keep this text',
  });
  expect(window.localStorage.getItem(editNoteDraftKey(NOTE_ID))).toBeNull();
});

test('a 404 while saving lets the Owner discard the Draft', async ({ api }) => {
  const onDeleted = vi.fn<() => void>();

  api.use(
    handleGetNote({ body: aNote({ id: NOTE_ID, title: 'Gone soon', body: 'Old text' }) }),
    handleUpdateNote(() =>
      problemResponse({ title: 'Not Found', status: 404, detail: 'note not found' }),
    ),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} onDeleted={onDeleted} />);

  await screen.getByRole('button', { name: 'Edit' }).click();
  await screen.getByLabelText('Title').fill('Discard me');
  await screen.getByRole('button', { name: 'Save changes' }).click();

  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Discard Draft' }).click();

  await expect.poll(() => onDeleted.mock.calls.length).toBe(1);
  expect(window.localStorage.getItem(editNoteDraftKey(NOTE_ID))).toBeNull();
});

test('deleting a Note requires confirmation before sending DELETE', async ({ api }) => {
  const onDeleted = vi.fn<() => void>();
  let deleteCalls = 0;

  api.use(
    handleGetNote({ body: aNote({ id: NOTE_ID, title: 'Temporary note', body: 'Drop me' }) }),
    handleDeleteNote(() => {
      deleteCalls += 1;
      return new HttpResponse(null, { status: 204 });
    }),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} onDeleted={onDeleted} />);

  await screen.getByRole('button', { name: 'Delete' }).click();
  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByRole('heading', { name: 'Delete this Note?' })).toBeVisible();
  expect(deleteCalls).toBe(0);

  // Cancelling closes the dialog without deleting.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect.element(screen.getByRole('alertdialog')).not.toBeInTheDocument();
  expect(deleteCalls).toBe(0);

  // Confirming sends DELETE and notifies the caller.
  await screen.getByRole('button', { name: 'Delete' }).click();
  await screen.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();

  await expect.poll(() => onDeleted.mock.calls.length).toBe(1);
  expect(deleteCalls).toBe(1);
});

test('maps 422 field errors and rolls back on 5xx with the request id while keeping the Draft', async ({
  api,
}) => {
  let attempt = 0;
  api.use(
    handleGetNote({ body: aNote({ id: NOTE_ID, title: 'Draft test', body: 'Original body' }) }),
    handleUpdateNote(() => {
      attempt += 1;
      if (attempt === 1) {
        return problemResponse({
          title: 'Unprocessable Entity',
          status: 422,
          detail: 'validation failed',
          errors: [{ location: 'body.title', message: 'Title rejected by server' }],
        });
      }
      return problemResponse(
        {
          title: 'Internal Server Error',
          status: 500,
          detail: 'postgres connection reset',
        },
        { 'X-Request-Id': 'req-edit-500' },
      );
    }),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} />);
  await screen.getByRole('button', { name: 'Edit' }).click();

  await screen.getByLabelText('Title').fill('Server rejected');
  await screen.getByRole('button', { name: 'Save changes' }).click();

  await expect.element(screen.getByLabelText('Title')).toHaveAttribute('aria-invalid', 'true');
  await expect.element(screen.getByText('Title rejected by server')).toBeVisible();

  await screen.getByLabelText('Title').fill('Valid retry title');
  await expect.element(screen.getByText('Title rejected by server')).not.toBeInTheDocument();
  await screen.getByRole('button', { name: 'Save changes' }).click();

  // Rolled back to original heading, Draft stays in form, request id shown, API detail hidden.
  await expect.element(screen.getByRole('heading', { name: 'Draft test' })).toBeVisible();
  await expect.element(screen.getByLabelText('Title')).toHaveValue('Valid retry title');
  await expect.element(screen.getByText('Request id: req-edit-500')).toBeVisible();
  await expect.element(screen.getByText(/postgres connection reset/)).not.toBeInTheDocument();
});

test('renders Edit Conflict and confirmation dialogs in Vietnamese using glossary terms', async ({
  api,
}) => {
  setTestLocale('vi');
  api.use(
    handleGetNote({ body: aNote({ id: NOTE_ID, title: 'Việc cần làm', body: 'Mua sữa' }) }),
    handleUpdateNote(() =>
      problemResponse({ title: 'Precondition Failed', status: 412, detail: 'mismatch' }),
    ),
  );

  const screen = await renderWithApi(<NoteDetail noteId={NOTE_ID} />);
  await screen.getByRole('button', { name: 'Chỉnh sửa' }).click();
  await screen.getByLabelText('Tiêu đề').fill('Việc cần làm (mới)');
  await screen.getByRole('button', { name: 'Lưu thay đổi' }).click();

  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog.getByRole('heading', { name: 'Xung đột chỉnh sửa' })).toBeVisible();
  await expect
    .element(dialog.getByRole('button', { name: 'Tải phiên bản mới nhất' }))
    .toBeVisible();

  await dialog.getByRole('button', { name: 'Ghi đè' }).click();
  await expect.element(dialog.getByRole('heading', { name: 'Xác nhận ghi đè' })).toBeVisible();
});

test('updates live from Note Events and shows a localized notice when deleted remotely while reading', async ({
  api,
}) => {
  setTestLocale('vi');
  const note = aNote({ id: NOTE_ID, title: 'Ghi chú ban đầu', body: 'Nội dung cũ', version: 1 });
  const encoder = new TextEncoder();
  let sendEvent: ((event: NoteEventDto) => void) | undefined;

  api.use(
    // Register static `/api/v1/notes/events` before parameterized `/api/v1/notes/:id`.
    handleStreamNoteEvents(
      ({ request }) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(': connected\n\n'));
            sendEvent = (event) => {
              controller.enqueue(
                encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
              );
            };
            request.signal.addEventListener(
              'abort',
              () => {
                try {
                  controller.close();
                } catch {
                  // Already closed.
                }
              },
              { once: true },
            );
          },
        });
        return new HttpResponse(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      },
      { baseUrl: API_URL },
    ),
    handleGetNote({ body: note }),
  );

  const screen = await renderWithApi(
    <NoteEventsProvider baseReconnectDelayMs={20} maxReconnectDelayMs={50}>
      <NoteDetail noteId={NOTE_ID} />
    </NoteEventsProvider>,
  );

  await expect.element(screen.getByRole('heading', { name: 'Ghi chú ban đầu' })).toBeVisible();
  await expect.element(screen.getByText('Phiên bản 1')).toBeVisible();
  await expect.poll(() => sendEvent).toBeDefined();

  // Live update advances title, body, and Note Version without reloading.
  sendEvent?.({
    type: 'note.updated',
    note: { ...note, title: 'Ghi chú đã cập nhật', body: 'Nội dung mới', version: 2 },
  });
  await expect.element(screen.getByRole('heading', { name: 'Ghi chú đã cập nhật' })).toBeVisible();
  await expect.element(screen.getByText('Phiên bản 2')).toBeVisible();
  await expect.element(screen.getByText('Nội dung mới')).toBeVisible();

  // Live deletion while reading shows the localized alert and hides edit/delete controls.
  sendEvent?.({ type: 'note.deleted', note_id: NOTE_ID });
  await expect
    .element(screen.getByRole('alert'))
    .toMatchTextContent(/Ghi chú này đã bị xóa trên một thiết bị khác\./);
  await expect.element(screen.getByRole('button', { name: 'Chỉnh sửa' })).not.toBeInTheDocument();
  await expect.element(screen.getByRole('button', { name: 'Xóa' })).not.toBeInTheDocument();
});
