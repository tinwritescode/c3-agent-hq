import type {
  AttachmentListResponseDto,
  CursorNotePageResponseDto,
  NoteImportJobResponseDto,
  NoteResponseDto,
} from '@c3/api-contract';
import {
  getNoteImportJobQueryKey,
  getNoteOptions,
  getNoteQueryKey,
  listNoteAttachmentsQueryKey,
  listNotesInfiniteQueryKey,
  listNotesQueryKey,
} from '@c3/api-contract/react-query';
import { type InfiniteData, QueryObserver } from '@tanstack/react-query';
import { describe, expect, test, vi } from 'vitest';

import { anAttachment, aNote, aNoteImportJob, aNotePage } from '../testing/notes';
import { createTestClients } from '../testing/test-clients';

import { applyNoteEvent } from './apply-note-event';

describe('applyNoteEvent', () => {
  test('applies note.created to cached lists and ignores duplicate ids at the same or older Note Version', () => {
    const { api, queryClient } = createTestClients();
    const existing = aNote({ title: 'Existing', version: 1 });
    const incoming = aNote({ title: 'Created on phone', version: 1 });

    const listKey = listNotesInfiniteQueryKey({ client: api });
    const initialPages: InfiniteData<CursorNotePageResponseDto, string | undefined> = {
      pages: [aNotePage([existing])],
      pageParams: [undefined],
    };
    queryClient.setQueryData(listKey, initialPages);

    applyNoteEvent(queryClient, api, { type: 'note.created', note: incoming });

    const afterCreate = queryClient.getQueryData<typeof initialPages>(listKey);
    expect(afterCreate?.pages[0]?.items.map((item) => item.id)).toEqual([incoming.id, existing.id]);
    expect(
      queryClient.getQueryData<NoteResponseDto>(
        getNoteQueryKey({ client: api, path: { id: incoming.id } }),
      ),
    ).toEqual(incoming);

    // Echoed note.created for an already-cached Note Version is ignored (preserves reference).
    applyNoteEvent(queryClient, api, { type: 'note.created', note: incoming });
    expect(queryClient.getQueryData<typeof initialPages>(listKey)).toBe(afterCreate);
  });

  test('ignores note.updated events whose Note Version is already in the cache', () => {
    const { api, queryClient } = createTestClients();
    const noteV2 = aNote({ title: 'Current title (v2)', body: 'v2 body', version: 2 });
    const listKey = listNotesInfiniteQueryKey({ client: api });
    const detailKey = getNoteQueryKey({ client: api, path: { id: noteV2.id } });

    const initialList: InfiniteData<CursorNotePageResponseDto, string | undefined> = {
      pages: [aNotePage([noteV2])],
      pageParams: [undefined],
    };
    queryClient.setQueryData(listKey, initialList);
    queryClient.setQueryData(detailKey, noteV2);

    // Same version (2) is ignored.
    applyNoteEvent(queryClient, api, {
      type: 'note.updated',
      note: { ...noteV2, title: 'Echoed v2' },
    });
    expect(queryClient.getQueryData<NoteResponseDto>(detailKey)).toBe(noteV2);
    expect(queryClient.getQueryData<typeof initialList>(listKey)).toBe(initialList);

    // Older version (1) is ignored.
    applyNoteEvent(queryClient, api, {
      type: 'note.updated',
      note: { ...noteV2, title: 'Stale v1', version: 1 },
    });
    expect(queryClient.getQueryData<NoteResponseDto>(detailKey)).toBe(noteV2);
    expect(queryClient.getQueryData<typeof initialList>(listKey)).toBe(initialList);

    // Newer version (3) is applied to both detail and list caches.
    const noteV3: NoteResponseDto = { ...noteV2, title: 'Newer v3', version: 3 };
    applyNoteEvent(queryClient, api, { type: 'note.updated', note: noteV3 });

    expect(queryClient.getQueryData<NoteResponseDto>(detailKey)).toEqual(noteV3);
    expect(queryClient.getQueryData<typeof initialList>(listKey)?.pages[0]?.items[0]).toEqual(
      noteV3,
    );
  });

  test('applies note.deleted to cached lists and removes unobserved detail caches without evicting active observers', () => {
    const { api, queryClient } = createTestClients();
    const unobserved = aNote({ title: 'Unobserved note' });
    const observed = aNote({ title: 'Observed note' });

    const singleListKey = listNotesQueryKey({ client: api });
    const unobservedKey = getNoteQueryKey({ client: api, path: { id: unobserved.id } });
    const observedKey = getNoteQueryKey({ client: api, path: { id: observed.id } });

    queryClient.setQueryData(singleListKey, aNotePage([unobserved, observed]));
    queryClient.setQueryData(unobservedKey, unobserved);
    queryClient.setQueryData(observedKey, observed);

    const observer = new QueryObserver(
      queryClient,
      getNoteOptions({ client: api, path: { id: observed.id } }),
    );
    const unsubscribe = observer.subscribe(() => {});

    try {
      applyNoteEvent(queryClient, api, { type: 'note.deleted', note_id: unobserved.id });
      applyNoteEvent(queryClient, api, { type: 'note.deleted', note_id: observed.id });

      expect(queryClient.getQueryData<CursorNotePageResponseDto>(singleListKey)?.items).toEqual([]);
      expect(queryClient.getQueryData(unobservedKey)).toBeUndefined();
      // Active detail observer keeps its cached data so an open Draft editor is not unmounted.
      expect(queryClient.getQueryData<NoteResponseDto>(observedKey)).toEqual(observed);
    } finally {
      unsubscribe();
    }
  });

  test('replaces a matching optimistic or unsynced placeholder in place on note.created', () => {
    const { api, queryClient } = createTestClients();
    const existing = aNote({ title: 'Older note', body: 'Kept' });
    const optimistic = aNote({
      id: 'optimistic-11111111-1111-4111-8111-111111111111',
      title: 'Fresh note',
      body: 'Saved body',
    });
    const unsynced = aNote({
      id: 'temp-22222222-2222-4222-8222-222222222222',
      title: 'Offline note',
      body: 'Synced body',
    });

    const listKey = listNotesInfiniteQueryKey({ client: api });
    queryClient.setQueryData<InfiniteData<CursorNotePageResponseDto, string | undefined>>(listKey, {
      pages: [aNotePage([optimistic, unsynced, existing])],
      pageParams: [undefined],
    });

    const savedOptimistic = aNote({ title: 'Fresh note', body: 'Saved body', version: 1 });
    applyNoteEvent(queryClient, api, { type: 'note.created', note: savedOptimistic });

    const afterOptimistic =
      queryClient.getQueryData<InfiniteData<CursorNotePageResponseDto, string | undefined>>(
        listKey,
      );
    expect(afterOptimistic?.pages[0]?.items.map((item) => item.id)).toEqual([
      savedOptimistic.id,
      unsynced.id,
      existing.id,
    ]);

    const savedUnsynced = aNote({ title: 'Offline note', body: 'Synced body', version: 1 });
    applyNoteEvent(queryClient, api, { type: 'note.created', note: savedUnsynced });

    const afterUnsynced =
      queryClient.getQueryData<InfiniteData<CursorNotePageResponseDto, string | undefined>>(
        listKey,
      );
    expect(afterUnsynced?.pages[0]?.items.map((item) => item.id)).toEqual([
      savedOptimistic.id,
      savedUnsynced.id,
      existing.id,
    ]);
  });

  test('updates cached Attachments idempotently on attachment.added and attachment.removed without altering Note Version', () => {
    const { api, queryClient } = createTestClients();
    const note = aNote({ title: 'With attachments', version: 2 });
    const otherNote = aNote({ title: 'Unfetched attachments note', version: 1 });
    const first = anAttachment({ note_id: note.id, filename: 'first.png' });
    const second = anAttachment({
      note_id: note.id,
      filename: 'second.pdf',
      content_type: 'application/pdf',
    });
    const unfetched = anAttachment({
      note_id: otherNote.id,
      filename: 'orphan.txt',
      content_type: 'text/plain',
    });

    const detailKey = getNoteQueryKey({ client: api, path: { id: note.id } });
    const attachmentsKey = listNoteAttachmentsQueryKey({ client: api, path: { noteId: note.id } });
    const unfetchedKey = listNoteAttachmentsQueryKey({
      client: api,
      path: { noteId: otherNote.id },
    });

    queryClient.setQueryData(detailKey, note);
    queryClient.setQueryData<AttachmentListResponseDto>(attachmentsKey, { items: [first] });

    // attachment.added appends to an already-cached Attachment list without touching Note Version.
    applyNoteEvent(queryClient, api, { type: 'attachment.added', attachment: second });
    const afterAdd = queryClient.getQueryData<AttachmentListResponseDto>(attachmentsKey);
    expect(afterAdd?.items.map((item) => item.id)).toEqual([first.id, second.id]);
    expect(queryClient.getQueryData<NoteResponseDto>(detailKey)).toBe(note);

    // Duplicate attachment.added is a no-op (reference equality).
    applyNoteEvent(queryClient, api, { type: 'attachment.added', attachment: second });
    expect(queryClient.getQueryData<AttachmentListResponseDto>(attachmentsKey)).toBe(afterAdd);

    // Unfetched Attachment lists are NOT seeded with a partial single-item cache.
    applyNoteEvent(queryClient, api, { type: 'attachment.added', attachment: unfetched });
    expect(queryClient.getQueryData(unfetchedKey)).toBeUndefined();

    // attachment.removed removes the Attachment without altering Note Version.
    applyNoteEvent(queryClient, api, {
      type: 'attachment.removed',
      note_id: note.id,
      attachment_id: first.id,
    });
    const afterRemove = queryClient.getQueryData<AttachmentListResponseDto>(attachmentsKey);
    expect(afterRemove?.items.map((item) => item.id)).toEqual([second.id]);
    expect(queryClient.getQueryData<NoteResponseDto>(detailKey)).toBe(note);

    // Duplicate attachment.removed is a no-op (reference equality).
    applyNoteEvent(queryClient, api, {
      type: 'attachment.removed',
      note_id: note.id,
      attachment_id: first.id,
    });
    expect(queryClient.getQueryData<AttachmentListResponseDto>(attachmentsKey)).toBe(afterRemove);
  });

  test('invalidates the Note list on completed import.finished and updates tracked Note Import Job caches', () => {
    const { api, queryClient } = createTestClients();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const pendingJob = aNoteImportJob({ status: 'processing', total_items: 3, imported_count: 0 });
    const completedJob: NoteImportJobResponseDto = {
      ...pendingJob,
      status: 'completed',
      imported_count: 3,
      completed_at: '2026-01-01T09:00:05.000Z',
      updated_at: '2026-01-01T09:00:05.000Z',
    };
    const jobKey = getNoteImportJobQueryKey({ client: api, path: { id: pendingJob.id } });
    queryClient.setQueryData(jobKey, pendingJob);

    applyNoteEvent(queryClient, api, { type: 'import.finished', job: completedJob });

    expect(queryClient.getQueryData<NoteImportJobResponseDto>(jobKey)).toEqual(completedJob);
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: listNotesQueryKey({ client: api }),
    });

    // A failed Note Import Job updates its tracked job cache without invalidating the Note list.
    invalidateSpy.mockClear();
    const failingJob = aNoteImportJob({ status: 'processing', total_items: 2, imported_count: 0 });
    const failedJob: NoteImportJobResponseDto = {
      ...failingJob,
      status: 'failed',
      error_message: 'item[0].title must be between 1 and 120 characters',
      completed_at: '2026-01-01T09:00:06.000Z',
      updated_at: '2026-01-01T09:00:06.000Z',
    };
    const failingKey = getNoteImportJobQueryKey({ client: api, path: { id: failingJob.id } });
    queryClient.setQueryData(failingKey, failingJob);

    applyNoteEvent(queryClient, api, { type: 'import.finished', job: failedJob });

    expect(queryClient.getQueryData<NoteImportJobResponseDto>(failingKey)).toEqual(failedJob);
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Untracked import jobs are not added to the job cache, though completed ones still refresh Notes.
    const untrackedJob = aNoteImportJob({
      status: 'completed',
      total_items: 5,
      imported_count: 5,
      completed_at: '2026-01-01T09:00:07.000Z',
    });
    const untrackedKey = getNoteImportJobQueryKey({ client: api, path: { id: untrackedJob.id } });
    applyNoteEvent(queryClient, api, { type: 'import.finished', job: untrackedJob });

    expect(queryClient.getQueryData(untrackedKey)).toBeUndefined();
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
  });
});
