import type {
  AttachmentListResponseDto,
  CursorNotePageResponseDto,
  NoteEventDto,
  NoteImportJobResponseDto,
  NoteResponseDto,
} from '@c3/api-contract';
import {
  getNoteImportJobQueryKey,
  getNoteQueryKey,
  listNoteAttachmentsQueryKey,
  listNotesQueryKey,
} from '@c3/api-contract/react-query';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import type { ApiClient } from '../api-client';

type NoteListCache =
  | CursorNotePageResponseDto
  | InfiniteData<CursorNotePageResponseDto, string | undefined>;

function isInfiniteNotePages(
  value: NoteListCache,
): value is InfiniteData<CursorNotePageResponseDto, string | undefined> {
  return 'pages' in value;
}

function findNoteInList(current: NoteListCache, noteId: string): NoteResponseDto | undefined {
  if (isInfiniteNotePages(current)) {
    for (const page of current.pages) {
      const found = page.items.find((item) => item.id === noteId);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }
  return current.items.find((item) => item.id === noteId);
}

function isMatchingPlaceholder(item: NoteResponseDto, note: NoteResponseDto): boolean {
  return (
    (item.id.startsWith('optimistic-') || item.id.startsWith('temp-')) &&
    item.title === note.title &&
    item.body === note.body
  );
}

function replaceFirstMatchingPlaceholder(
  current: NoteListCache,
  note: NoteResponseDto,
): NoteListCache | undefined {
  if (isInfiniteNotePages(current)) {
    let replaced = false;
    const pages = current.pages.map((page) => {
      if (replaced) {
        return page;
      }
      const index = page.items.findIndex((item) => isMatchingPlaceholder(item, note));
      if (index === -1) {
        return page;
      }
      replaced = true;
      return {
        ...page,
        items: page.items.map((item, i) => (i === index ? note : item)),
      };
    });
    return replaced ? { ...current, pages } : undefined;
  }

  const index = current.items.findIndex((item) => isMatchingPlaceholder(item, note));
  if (index === -1) {
    return undefined;
  }
  return {
    ...current,
    items: current.items.map((item, i) => (i === index ? note : item)),
  };
}

function applyCreatedToList(
  current: NoteListCache | undefined,
  note: NoteResponseDto,
): NoteListCache | undefined {
  if (current === undefined) {
    return current;
  }
  const existing = findNoteInList(current, note.id);
  if (existing !== undefined) {
    if (existing.version >= note.version) {
      return current;
    }
    return applyUpdatedToList(current, note);
  }
  const withReplacedPlaceholder = replaceFirstMatchingPlaceholder(current, note);
  if (withReplacedPlaceholder !== undefined) {
    return withReplacedPlaceholder;
  }
  if (isInfiniteNotePages(current)) {
    const [firstPage, ...restPages] = current.pages;
    if (firstPage === undefined) {
      return current;
    }
    return {
      ...current,
      pages: [{ ...firstPage, items: [note, ...firstPage.items] }, ...restPages],
    };
  }
  return { ...current, items: [note, ...current.items] };
}

function applyUpdatedToList(
  current: NoteListCache | undefined,
  note: NoteResponseDto,
): NoteListCache | undefined {
  if (current === undefined) {
    return current;
  }
  const existing = findNoteInList(current, note.id);
  if (existing === undefined || existing.version >= note.version) {
    return current;
  }
  const mapItem = (item: NoteResponseDto) => (item.id === note.id ? note : item);
  if (isInfiniteNotePages(current)) {
    return {
      ...current,
      pages: current.pages.map((page) => ({
        ...page,
        items: page.items.map(mapItem),
      })),
    };
  }
  return { ...current, items: current.items.map(mapItem) };
}

function applyDeletedToList(
  current: NoteListCache | undefined,
  noteId: string,
): NoteListCache | undefined {
  if (current === undefined) {
    return current;
  }
  if (findNoteInList(current, noteId) === undefined) {
    return current;
  }
  const keepItem = (item: NoteResponseDto) => item.id !== noteId;
  if (isInfiniteNotePages(current)) {
    return {
      ...current,
      pages: current.pages.map((page) => ({
        ...page,
        items: page.items.filter(keepItem),
      })),
    };
  }
  return { ...current, items: current.items.filter(keepItem) };
}

/**
 * Applies a live Note Event to cached Note, Attachment, and Note Import Job queries.
 * Ignores stale Note Versions, updates only already-cached Attachment lists without
 * touching Note Versions (ADR 0010), and invalidates the Note list when an import completes.
 */
export function applyNoteEvent(
  queryClient: QueryClient,
  client: ApiClient,
  event: NoteEventDto,
): void {
  const listKey = listNotesQueryKey({ client });

  switch (event.type) {
    case 'note.created': {
      queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
        applyCreatedToList(current, event.note),
      );
      const detailKey = getNoteQueryKey({ client, path: { id: event.note.id } });
      const existingDetail = queryClient.getQueryData<NoteResponseDto>(detailKey);
      if (existingDetail === undefined || existingDetail.version < event.note.version) {
        queryClient.setQueryData<NoteResponseDto>(detailKey, event.note);
      }
      return;
    }

    case 'note.updated': {
      queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
        applyUpdatedToList(current, event.note),
      );
      const detailKey = getNoteQueryKey({ client, path: { id: event.note.id } });
      const existingDetail = queryClient.getQueryData<NoteResponseDto>(detailKey);
      if (existingDetail !== undefined && existingDetail.version < event.note.version) {
        queryClient.setQueryData<NoteResponseDto>(detailKey, event.note);
      }
      return;
    }

    case 'note.deleted': {
      queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
        applyDeletedToList(current, event.note_id),
      );
      const detailKey = getNoteQueryKey({ client, path: { id: event.note_id } });
      const detailQuery = queryClient.getQueryCache().find({ queryKey: detailKey, exact: true });
      // Only evict unobserved detail queries; an active detail view (e.g. an open Draft editor)
      // reacts via `useNoteEventListener` so we never unmount unsaved edits with a sudden 404.
      if (detailQuery !== undefined && detailQuery.getObserversCount() === 0) {
        queryClient.removeQueries({ queryKey: detailKey, exact: true });
      }
      const attachmentsKey = listNoteAttachmentsQueryKey({
        client,
        path: { noteId: event.note_id },
      });
      const attachmentsQuery = queryClient
        .getQueryCache()
        .find({ queryKey: attachmentsKey, exact: true });
      if (attachmentsQuery !== undefined && attachmentsQuery.getObserversCount() === 0) {
        queryClient.removeQueries({ queryKey: attachmentsKey, exact: true });
      }
      return;
    }

    case 'attachment.added': {
      const attachmentsKey = listNoteAttachmentsQueryKey({
        client,
        path: { noteId: event.attachment.note_id },
      });
      queryClient.setQueryData<AttachmentListResponseDto>(attachmentsKey, (current) => {
        if (current === undefined) {
          return current;
        }
        if (current.items.some((item) => item.id === event.attachment.id)) {
          return current;
        }
        return {
          ...current,
          items: [...current.items, event.attachment],
        };
      });
      return;
    }

    case 'attachment.removed': {
      const attachmentsKey = listNoteAttachmentsQueryKey({
        client,
        path: { noteId: event.note_id },
      });
      queryClient.setQueryData<AttachmentListResponseDto>(attachmentsKey, (current) => {
        if (current === undefined) {
          return current;
        }
        if (!current.items.some((item) => item.id === event.attachment_id)) {
          return current;
        }
        return {
          ...current,
          items: current.items.filter((item) => item.id !== event.attachment_id),
        };
      });
      return;
    }

    case 'import.finished': {
      const jobKey = getNoteImportJobQueryKey({ client, path: { id: event.job.id } });
      const trackedJobQuery = queryClient.getQueryCache().find({ queryKey: jobKey, exact: true });
      if (trackedJobQuery !== undefined) {
        const existingJob = queryClient.getQueryData<NoteImportJobResponseDto>(jobKey);
        if (
          existingJob === undefined ||
          existingJob.status !== event.job.status ||
          existingJob.imported_count !== event.job.imported_count ||
          existingJob.updated_at !== event.job.updated_at ||
          existingJob.error_message !== event.job.error_message
        ) {
          queryClient.setQueryData<NoteImportJobResponseDto>(jobKey, event.job);
        }
      }
      if (event.job.status === 'completed') {
        void queryClient.invalidateQueries({ queryKey: listKey });
      }
      return;
    }

    default: {
      const _exhaustive: never = event;
      throw new Error(`unhandled note event: ${String(_exhaustive)}`);
    }
  }
}
