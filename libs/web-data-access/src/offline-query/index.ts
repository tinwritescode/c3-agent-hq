import type { AttachmentListResponseDto, NoteResponseDto } from '@c3/api-contract';
import {
  getNoteOptions,
  getNoteQueryKey,
  listNoteAttachmentsOptions,
  listNoteAttachmentsQueryKey,
  listNotesInfiniteOptions,
  listNotesInfiniteQueryKey,
} from '@c3/api-contract/react-query';
import { onlineManager, type QueryClient } from '@tanstack/react-query';

import type { ApiClient } from '../api-client';
import { ApiError } from '../errors';
import { isTemporaryNoteId } from '../offline-sync';

/**
 * Loads the Notes infinite list for the `/notes/` route. Returns cached data (including data
 * restored from IndexedDB) immediately; fails fast with a network error when offline and uncached
 * instead of hanging while TanStack Query waits for reconnect.
 */
export async function loadNotesList(queryClient: QueryClient, api: ApiClient) {
  const options = listNotesInfiniteOptions({ client: api });
  const cached = queryClient.getQueryData(options.queryKey);
  if (cached === undefined && !onlineManager.isOnline()) {
    throw new ApiError({ kind: 'network', requestId: '' });
  }
  return queryClient.infiniteQuery({
    ...options,
    staleTime: 'static',
  });
}

/**
 * Loads a single Note for `/notes/$noteId`. When offline and the Note detail was not opened yet,
 * falls back to the Note already seen in the cached Notes list so the Owner can still read it.
 */
export async function loadNoteDetail(
  queryClient: QueryClient,
  api: ApiClient,
  noteId: string,
): Promise<NoteResponseDto> {
  const options = getNoteOptions({ client: api, path: { id: noteId } });
  const existing = queryClient.getQueryData(options.queryKey);

  // Unsynced Notes exist only in local cache until their queued create succeeds; never query the API.
  if (isTemporaryNoteId(noteId)) {
    if (existing !== undefined) {
      return existing;
    }
    const seeded = seedNoteFromListCache(queryClient, api, noteId);
    if (seeded !== undefined) {
      return seeded;
    }
    throw new ApiError({ kind: 'not-found', requestId: '' });
  }

  if (existing !== undefined) {
    return queryClient.query({
      ...options,
      staleTime: 'static',
    });
  }

  if (!onlineManager.isOnline()) {
    const seeded = seedNoteFromListCache(queryClient, api, noteId);
    if (seeded !== undefined) {
      return seeded;
    }
    throw new ApiError({ kind: 'network', requestId: '' });
  }

  return queryClient.query({
    ...options,
    staleTime: 'static',
  });
}

/**
 * Loads ready Attachments for `/notes/$noteId`. When offline and uncached, falls back to an empty
 * list so an offline Note seeded from the list cache still opens cleanly without hanging.
 */
export async function loadNoteAttachments(
  queryClient: QueryClient,
  api: ApiClient,
  noteId: string,
): Promise<AttachmentListResponseDto> {
  if (isTemporaryNoteId(noteId)) {
    return { items: [] };
  }
  const options = listNoteAttachmentsOptions({ client: api, path: { noteId } });
  const existing = queryClient.getQueryData(options.queryKey);
  if (existing !== undefined) {
    return queryClient.query({
      ...options,
      staleTime: 'static',
    });
  }
  if (!onlineManager.isOnline()) {
    const empty: AttachmentListResponseDto = { items: [] };
    queryClient.setQueryData(listNoteAttachmentsQueryKey({ client: api, path: { noteId } }), empty);
    return empty;
  }
  return queryClient.query({
    ...options,
    staleTime: 'static',
  });
}

function seedNoteFromListCache(
  queryClient: QueryClient,
  api: ApiClient,
  noteId: string,
): NoteResponseDto | undefined {
  const listKey = listNotesInfiniteQueryKey({ client: api });
  const listData = queryClient.getQueryData(listNotesInfiniteOptions({ client: api }).queryKey);
  if (listData === undefined) {
    return undefined;
  }
  for (const page of listData.pages) {
    const found = page.items.find((item) => item.id === noteId);
    if (found !== undefined) {
      const listState = queryClient.getQueryState(listKey);
      queryClient.setQueryData(
        getNoteQueryKey({ client: api, path: { id: noteId } }),
        found,
        listState === undefined ? undefined : { updatedAt: listState.dataUpdatedAt },
      );
      return found;
    }
  }
  return undefined;
}
