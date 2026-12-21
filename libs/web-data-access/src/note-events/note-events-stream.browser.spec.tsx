import type { NoteEventDto } from '@c3/api-contract';
import {
  handleListNoteAttachments,
  handleListNotes,
  handleStreamNoteEvents,
  problemResponse,
} from '@c3/api-contract/msw';
import { listNoteAttachmentsOptions, listNotesInfiniteOptions } from '@c3/api-contract/react-query';
import { useSuspenseInfiniteQuery, useSuspenseQuery } from '@tanstack/react-query';
import { HttpResponse } from 'msw';
import { expect } from 'vitest';

import { useApiClient } from '../api-client';
import {
  anAttachment,
  aNote,
  aNoteImportJob,
  aNotePage,
  API_URL,
  renderWithApi,
  test,
} from '../testing';

import { NoteEventsProvider } from './note-events-provider';

interface SseStreamController {
  readonly send: (event: NoteEventDto) => void;
  readonly close: () => void;
  readonly aborted: () => boolean;
}

function createControlledSseResponse(request: Request): {
  readonly response: Response;
  readonly control: SseStreamController;
} {
  const encoder = new TextEncoder();
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let closed = false;
  let wasAborted = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      controller.enqueue(encoder.encode(': connected\n\n'));
      request.signal.addEventListener(
        'abort',
        () => {
          wasAborted = true;
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // Already closed.
            }
          }
        },
        { once: true },
      );
    },
    cancel() {
      wasAborted = true;
      closed = true;
    },
  });

  return {
    response: new HttpResponse(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    }),
    control: {
      send: (event) => {
        if (!closed && streamController !== undefined) {
          const frame = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
          streamController.enqueue(encoder.encode(frame));
        }
      },
      close: () => {
        if (!closed && streamController !== undefined) {
          closed = true;
          streamController.close();
        }
      },
      aborted: () => wasAborted,
    },
  };
}

function LiveNotesList() {
  const client = useApiClient();
  const { data } = useSuspenseInfiniteQuery(listNotesInfiniteOptions({ client }));
  const items = data.pages.flatMap((page) => page.items);
  return (
    <ul>
      {items.map((note) => (
        <li key={note.id}>
          {note.title} (v{note.version})
        </li>
      ))}
    </ul>
  );
}

test('applies live note.created, note.updated, and note.deleted events with Bearer auth and ignores stale versions', async ({
  api,
}) => {
  const initial = aNote({ title: 'Initial note', version: 1 });
  const created = aNote({ title: 'From other device', version: 1 });
  const authHeaders: Array<string | null> = [];
  let streamControl: SseStreamController | undefined;

  api.use(
    handleListNotes({ body: aNotePage([initial]) }, { baseUrl: API_URL }),
    handleStreamNoteEvents(
      ({ request }) => {
        authHeaders.push(request.headers.get('authorization'));
        const { response, control } = createControlledSseResponse(request);
        streamControl = control;
        return response;
      },
      { baseUrl: API_URL },
    ),
  );

  const screen = await renderWithApi(
    <NoteEventsProvider baseReconnectDelayMs={20} maxReconnectDelayMs={50}>
      <LiveNotesList />
    </NoteEventsProvider>,
  );

  await expect.element(screen.getByText('Initial note (v1)')).toBeVisible();
  await expect.poll(() => streamControl).toBeDefined();
  expect(authHeaders).toEqual(['Bearer test-token']);

  // Live note.created appears without reloading.
  streamControl?.send({ type: 'note.created', note: created });
  await expect.element(screen.getByText('From other device (v1)')).toBeVisible();

  // Live note.updated with newer Note Version updates in place.
  streamControl?.send({
    type: 'note.updated',
    note: { ...created, title: 'Edited on other device', version: 2 },
  });
  await expect.element(screen.getByText('Edited on other device (v2)')).toBeVisible();

  // Stale note.updated (version 1 <= 2) is ignored.
  streamControl?.send({
    type: 'note.updated',
    note: { ...created, title: 'Stale title', version: 1 },
  });
  await expect.element(screen.getByText('Edited on other device (v2)')).toBeVisible();
  await expect.element(screen.getByText('Stale title (v1)')).not.toBeInTheDocument();

  // Live note.deleted removes the Note from the list.
  streamControl?.send({ type: 'note.deleted', note_id: created.id });
  await expect.element(screen.getByText('Edited on other device (v2)')).not.toBeInTheDocument();
  await expect.element(screen.getByText('Initial note (v1)')).toBeVisible();

  // Unmounting aborts the active SSE stream cleanly.
  await screen.unmount();
  await expect.poll(() => streamControl?.aborted()).toBe(true);
});

test('invalidates cached queries after reconnecting from a dropped stream', async ({ api }) => {
  const initial = aNote({ title: 'Before drop', version: 1 });
  const missedWhileDisconnected = aNote({ title: 'Missed while disconnected', version: 1 });

  let listFetches = 0;
  let sseConnections = 0;
  let firstStream: SseStreamController | undefined;

  api.use(
    handleListNotes(
      () => {
        listFetches += 1;
        return HttpResponse.json(
          listFetches === 1 ? aNotePage([initial]) : aNotePage([missedWhileDisconnected, initial]),
        );
      },
      { baseUrl: API_URL },
    ),
    handleStreamNoteEvents(
      ({ request }) => {
        sseConnections += 1;
        const { response, control } = createControlledSseResponse(request);
        if (sseConnections === 1) {
          firstStream = control;
        }
        return response;
      },
      { baseUrl: API_URL },
    ),
  );

  const screen = await renderWithApi(
    <NoteEventsProvider baseReconnectDelayMs={20} maxReconnectDelayMs={50}>
      <LiveNotesList />
    </NoteEventsProvider>,
  );

  await expect.element(screen.getByText('Before drop (v1)')).toBeVisible();
  await expect.poll(() => sseConnections).toBe(1);
  expect(listFetches).toBe(1);

  // Drop the SSE stream: client reconnects and invalidates cached queries to catch up without replay.
  firstStream?.close();

  await expect.poll(() => sseConnections).toBeGreaterThanOrEqual(2);
  await expect.element(screen.getByText('Missed while disconnected (v1)')).toBeVisible();
  expect(listFetches).toBeGreaterThanOrEqual(2);
});

test('stops reconnecting on 401 Unauthorized', async ({ api }) => {
  let sseAttempts = 0;
  api.use(
    handleListNotes({ body: aNotePage([]) }, { baseUrl: API_URL }),
    handleStreamNoteEvents(
      () => {
        sseAttempts += 1;
        return problemResponse({
          title: 'Unauthorized',
          status: 401,
          detail: 'invalid token',
        });
      },
      { baseUrl: API_URL },
    ),
  );

  await renderWithApi(
    <NoteEventsProvider baseReconnectDelayMs={20} maxReconnectDelayMs={50}>
      <LiveNotesList />
    </NoteEventsProvider>,
  );

  await expect.poll(() => sseAttempts).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(sseAttempts).toBe(1);
});

function LiveAttachmentsAndNotes({ noteId }: { readonly noteId: string }) {
  const client = useApiClient();
  const { data: notesData } = useSuspenseInfiniteQuery(listNotesInfiniteOptions({ client }));
  const { data: attachmentsData } = useSuspenseQuery(
    listNoteAttachmentsOptions({ client, path: { noteId } }),
  );
  const notes = notesData.pages.flatMap((page) => page.items);
  return (
    <div>
      <ul>
        {notes.map((note) => (
          <li key={note.id}>{note.title}</li>
        ))}
      </ul>
      <ul>
        {attachmentsData.items.map((att) => (
          <li key={att.id}>{att.filename}</li>
        ))}
      </ul>
    </div>
  );
}

test('applies live attachment.added, attachment.removed, and import.finished events to Attachments and Note list', async ({
  api,
}) => {
  const hostNote = aNote({ title: 'Host Note', version: 1 });
  const importedNote = aNote({ title: 'Bulk Imported Note', version: 1 });
  const addedAttachment = anAttachment({
    note_id: hostNote.id,
    filename: 'live-diagram.png',
    content_type: 'image/png',
  });

  let listFetches = 0;
  let streamControl: SseStreamController | undefined;

  api.use(
    handleListNotes(
      () => {
        listFetches += 1;
        return HttpResponse.json(
          listFetches === 1 ? aNotePage([hostNote]) : aNotePage([importedNote, hostNote]),
        );
      },
      { baseUrl: API_URL },
    ),
    handleListNoteAttachments({ body: { items: [] } }, { baseUrl: API_URL }),
    handleStreamNoteEvents(
      ({ request }) => {
        const { response, control } = createControlledSseResponse(request);
        streamControl = control;
        return response;
      },
      { baseUrl: API_URL },
    ),
  );

  const screen = await renderWithApi(
    <NoteEventsProvider baseReconnectDelayMs={20} maxReconnectDelayMs={50}>
      <LiveAttachmentsAndNotes noteId={hostNote.id} />
    </NoteEventsProvider>,
  );

  await expect.element(screen.getByText('Host Note')).toBeVisible();
  await expect.poll(() => streamControl).toBeDefined();

  // attachment.added appears live.
  streamControl?.send({ type: 'attachment.added', attachment: addedAttachment });
  await expect.element(screen.getByText('live-diagram.png')).toBeVisible();

  // attachment.removed disappears live.
  streamControl?.send({
    type: 'attachment.removed',
    note_id: hostNote.id,
    attachment_id: addedAttachment.id,
  });
  await expect.element(screen.getByText('live-diagram.png')).not.toBeInTheDocument();

  // import.finished (completed) invalidates the Note list so imported Notes appear live.
  streamControl?.send({
    type: 'import.finished',
    job: aNoteImportJob({
      status: 'completed',
      total_items: 1,
      imported_count: 1,
      completed_at: '2026-01-01T09:00:05.000Z',
    }),
  });
  await expect.element(screen.getByText('Bulk Imported Note')).toBeVisible();
  expect(listFetches).toBeGreaterThanOrEqual(2);
});
