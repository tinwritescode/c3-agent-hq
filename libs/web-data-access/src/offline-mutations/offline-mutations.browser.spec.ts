import type { NoteResponseDto } from '@c3/api-contract';
import {
  handleCreateNote,
  handleDeleteNote,
  handleListNotes,
  handleUpdateNote,
  problemResponse,
} from '@c3/api-contract/msw';
import { getNoteQueryKey, listNotesInfiniteOptions } from '@c3/api-contract/react-query';
import { zCreateNoteBody, zUpdateNoteBody } from '@c3/api-contract/zod';
import { onlineManager } from '@tanstack/react-query';
import { HttpResponse } from 'msw';
import { afterEach, expect } from 'vitest';

import { attachQueryCachePersistence, createIndexedDbPersister } from '../persister';
import { aNote, aNotePage, createTestClients, test } from '../testing';

import {
  CREATE_NOTE_MUTATION_KEY,
  type CreateNoteMutationVariables,
  createTemporaryNoteId,
  DELETE_NOTE_MUTATION_KEY,
  type DeleteNoteMutationVariables,
  isTemporaryNoteId,
  isValidNoteRouteId,
  mergeEditIntoPendingCreate,
  UPDATE_NOTE_MUTATION_KEY,
  type UpdateNoteMutationVariables,
} from './index';

const databasesToClean: string[] = [];

function uniqueDbName(): string {
  const name = `c3-test-offline-mut-${crypto.randomUUID()}`;
  databasesToClean.push(name);
  return name;
}

afterEach(async () => {
  onlineManager.setOnline(true);
  while (databasesToClean.length > 0) {
    const dbName = databasesToClean.pop();
    if (dbName !== undefined) {
      await new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(dbName);
        request.addEventListener('success', () => {
          resolve();
        });
        request.addEventListener('error', () => {
          resolve();
        });
        request.addEventListener('blocked', () => {
          resolve();
        });
      });
    }
  }
});

test('validates temporary Unsynced Note ids separately from real UUIDs and invalid strings', () => {
  const tempId = createTemporaryNoteId();
  const realId = '550e8400-e29b-41d4-a716-446655440000';

  expect(isTemporaryNoteId(tempId)).toBe(true);
  expect(isValidNoteRouteId(tempId)).toBe(true);

  expect(isTemporaryNoteId(realId)).toBe(false);
  expect(isValidNoteRouteId(realId)).toBe(true);

  expect(isTemporaryNoteId('temp-not-a-uuid')).toBe(false);
  expect(isValidNoteRouteId('temp-not-a-uuid')).toBe(false);
  expect(isValidNoteRouteId('not-a-uuid')).toBe(false);
});

test('pauses offline mutations in IndexedDB and resumes them in FIFO order reusing their Idempotency-Key', async ({
  api: mockApi,
}) => {
  const dbName = uniqueDbName();
  const existingEditNote = aNote({
    id: '550e8400-e29b-41d4-a716-446655440001',
    title: 'Existing note',
    body: 'Original body',
    version: 1,
  });
  const existingDeleteNote = aNote({
    id: '550e8400-e29b-41d4-a716-446655440002',
    title: 'Delete me offline',
    body: 'Bye',
    version: 1,
  });
  const createdServerId = '550e8400-e29b-41d4-a716-446655440099';
  const expectedKey = crypto.randomUUID();

  const requestLog: string[] = [];
  let receivedIdempotencyKey: string | null = null;
  let receivedIfMatch: string | null = null;

  mockApi.use(
    handleListNotes({ body: aNotePage([existingEditNote, existingDeleteNote]) }),
    handleCreateNote(async ({ request }) => {
      receivedIdempotencyKey = request.headers.get('idempotency-key');
      const body = zCreateNoteBody.parse(await request.json());
      requestLog.push(`POST:${body.title}`);
      return HttpResponse.json(
        aNote({ id: createdServerId, title: body.title, body: body.body ?? '', version: 1 }),
        { status: 201 },
      );
    }),
    handleUpdateNote(async ({ params, request }) => {
      receivedIfMatch = request.headers.get('if-match');
      const body = zUpdateNoteBody.parse(await request.json());
      requestLog.push(`PATCH:${params.id}:${body.title ?? ''}`);
      return HttpResponse.json(
        aNote({
          ...existingEditNote,
          title: body.title ?? existingEditNote.title,
          body: body.body ?? existingEditNote.body,
          version: 2,
        }),
      );
    }),
    handleDeleteNote(({ params }) => {
      requestLog.push(`DELETE:${params.id}`);
      return new HttpResponse(null, { status: 204 });
    }),
  );

  // Session 1: seed cache online, then go offline and queue create -> update -> delete.
  const { api: firstApi, queryClient: firstClient } = createTestClients();
  const firstPersistence = attachQueryCachePersistence({
    queryClient: firstClient,
    persister: createIndexedDbPersister({ dbName }),
    throttleMs: 10,
  });
  await firstPersistence.restored;

  firstClient.setQueryData(listNotesInfiniteOptions({ client: firstApi }).queryKey, {
    pages: [aNotePage([existingEditNote, existingDeleteNote])],
    pageParams: [undefined],
  });
  firstClient.setQueryData(
    getNoteQueryKey({ client: firstApi, path: { id: existingEditNote.id } }),
    existingEditNote,
  );

  onlineManager.setOnline(false);

  const tempId = createTemporaryNoteId();
  const createVars: CreateNoteMutationVariables = {
    tempId,
    title: 'Queued offline note',
    body: 'Created without internet',
    idempotencyKey: expectedKey,
    createdAt: new Date().toISOString(),
    queuedOffline: true,
  };
  const updateVars: UpdateNoteMutationVariables = {
    id: existingEditNote.id,
    title: 'Existing note (offline edit)',
    body: 'Edited without internet',
    baseVersion: 1,
    ifMatch: '"1"',
    queuedOffline: true,
  };
  const deleteVars: DeleteNoteMutationVariables = {
    id: existingDeleteNote.id,
    queuedOffline: true,
  };

  void firstClient
    .getMutationCache()
    .build(firstClient, { mutationKey: CREATE_NOTE_MUTATION_KEY })
    .execute(createVars);
  void firstClient
    .getMutationCache()
    .build(firstClient, { mutationKey: UPDATE_NOTE_MUTATION_KEY })
    .execute(updateVars);
  void firstClient
    .getMutationCache()
    .build(firstClient, { mutationKey: DELETE_NOTE_MUTATION_KEY })
    .execute(deleteVars);

  await expect.poll(() => firstClient.getMutationCache().getAll().length).toBe(3);
  await expect
    .poll(() =>
      firstClient
        .getMutationCache()
        .getAll()
        .every((m) => m.state.isPaused),
    )
    .toBe(true);
  expect(requestLog).toEqual([]);

  await firstPersistence.persistNow();
  firstPersistence.dispose();

  // Session 2: reload into a fresh QueryClient while still offline, then reconnect.
  const { queryClient: secondClient } = createTestClients();
  const secondPersistence = attachQueryCachePersistence({
    queryClient: secondClient,
    persister: createIndexedDbPersister({ dbName }),
    throttleMs: 10,
  });
  expect(await secondPersistence.restored).toBe(true);
  expect(secondClient.getMutationCache().getAll()).toHaveLength(3);
  expect(requestLog).toEqual([]);

  // Come back online and resume paused mutations strictly in FIFO order.
  onlineManager.setOnline(true);
  await secondClient.resumePausedMutations();

  expect(requestLog).toEqual([
    'POST:Queued offline note',
    `PATCH:${existingEditNote.id}:Existing note (offline edit)`,
    `DELETE:${existingDeleteNote.id}`,
  ]);
  expect(receivedIdempotencyKey).toBe(expectedKey);
  expect(receivedIfMatch).toBe('"1"');
  secondPersistence.dispose();
});

test('merges edits made to an Unsynced Note into its pending create across IndexedDB reload', async ({
  api: mockApi,
}) => {
  const dbName = uniqueDbName();
  const expectedKey = crypto.randomUUID();
  const createdPayloads: { title: string; body: string | undefined; key: string | null }[] = [];
  let patchCalls = 0;

  mockApi.use(
    handleListNotes({ body: aNotePage([]) }),
    handleCreateNote(async ({ request }) => {
      const parsed = zCreateNoteBody.parse(await request.json());
      createdPayloads.push({
        title: parsed.title,
        body: parsed.body,
        key: request.headers.get('idempotency-key'),
      });
      return HttpResponse.json(
        aNote({ title: parsed.title, body: parsed.body ?? '', version: 1 }),
        { status: 201 },
      );
    }),
    handleUpdateNote(() => {
      patchCalls += 1;
      return HttpResponse.json(aNote());
    }),
  );

  const { api: firstApi, queryClient: firstClient } = createTestClients();
  const firstPersistence = attachQueryCachePersistence({
    queryClient: firstClient,
    persister: createIndexedDbPersister({ dbName }),
    throttleMs: 10,
  });
  await firstPersistence.restored;

  firstClient.setQueryData(listNotesInfiniteOptions({ client: firstApi }).queryKey, {
    pages: [aNotePage([])],
    pageParams: [undefined],
  });

  onlineManager.setOnline(false);

  const tempId = createTemporaryNoteId();
  void firstClient
    .getMutationCache()
    .build(firstClient, { mutationKey: CREATE_NOTE_MUTATION_KEY })
    .execute({
      tempId,
      title: 'Initial offline title',
      body: 'Initial offline body',
      idempotencyKey: expectedKey,
      createdAt: new Date().toISOString(),
      queuedOffline: true,
    } satisfies CreateNoteMutationVariables);

  await expect
    .poll(() =>
      firstClient
        .getMutationCache()
        .getAll()
        .some((m) => m.state.isPaused),
    )
    .toBe(true);

  const merged = mergeEditIntoPendingCreate(firstClient, firstApi, {
    tempId,
    title: 'Merged offline title',
    body: 'Merged offline body',
  });
  expect(merged).toBe(true);

  const cached = firstClient.getQueryData<NoteResponseDto>(
    getNoteQueryKey({ client: firstApi, path: { id: tempId } }),
  );
  expect(cached?.title).toBe('Merged offline title');
  expect(cached?.body).toBe('Merged offline body');

  await firstPersistence.persistNow();
  firstPersistence.dispose();

  // Reload online: persister restores the merged create mutation and resumes it automatically.
  onlineManager.setOnline(true);
  const { queryClient: secondClient } = createTestClients();
  const secondPersistence = attachQueryCachePersistence({
    queryClient: secondClient,
    persister: createIndexedDbPersister({ dbName }),
    throttleMs: 10,
  });
  await secondPersistence.restored;

  await expect.poll(() => createdPayloads.length).toBe(1);
  expect(createdPayloads).toEqual([
    {
      title: 'Merged offline title',
      body: 'Merged offline body',
      key: expectedKey,
    },
  ]);
  expect(patchCalls).toBe(0);
  secondPersistence.dispose();
});

test('treats 404 as success when replaying a queued offline delete', async ({ api: mockApi }) => {
  const goneId = '550e8400-e29b-41d4-a716-446655440077';
  const reported: unknown[] = [];
  let deleteCalls = 0;

  mockApi.use(
    handleListNotes({ body: aNotePage([]) }),
    handleDeleteNote(() => {
      deleteCalls += 1;
      return problemResponse({ title: 'Not Found', status: 404, detail: 'already deleted' });
    }),
  );

  const { api, queryClient } = createTestClients({
    reportError: (error) => {
      reported.push(error);
    },
  });
  queryClient.setQueryData(listNotesInfiniteOptions({ client: api }).queryKey, {
    pages: [aNotePage([aNote({ id: goneId, title: 'Gone elsewhere' })])],
    pageParams: [undefined],
  });

  onlineManager.setOnline(false);

  const mutation = queryClient
    .getMutationCache()
    .build(queryClient, { mutationKey: DELETE_NOTE_MUTATION_KEY });
  void mutation.execute({ id: goneId, queuedOffline: true } satisfies DeleteNoteMutationVariables);

  await expect.poll(() => mutation.state.isPaused).toBe(true);
  expect(deleteCalls).toBe(0);

  onlineManager.setOnline(true);
  await queryClient.resumePausedMutations();

  expect(deleteCalls).toBe(1);
  await expect.poll(() => mutation.state.status).toBe('success');
  expect(reported).toEqual([]);
});
