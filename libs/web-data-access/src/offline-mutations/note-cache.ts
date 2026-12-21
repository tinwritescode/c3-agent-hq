import type { CursorNotePageResponseDto, NoteResponseDto } from '@c3/api-contract';
import type { InfiniteData } from '@tanstack/react-query';

/** Either a single Note page or an infinite query of Note pages cached under `listNotesQueryKey`. */
export type NoteListCache =
  | CursorNotePageResponseDto
  | InfiniteData<CursorNotePageResponseDto, string | undefined>;

function isInfiniteNotePages(
  value: NoteListCache,
): value is InfiniteData<CursorNotePageResponseDto, string | undefined> {
  return 'pages' in value;
}

/** Inserts a new Note at the start of the first cached page. */
export function prependNoteToList(
  current: NoteListCache | undefined,
  note: NoteResponseDto,
): NoteListCache | undefined {
  if (current === undefined) {
    return current;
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

/** Replaces an optimistic or Unsynced Note (and deduplicates by real id) with the created Note from the API. */
export function replaceOptimisticNoteInList(
  current: NoteListCache | undefined,
  optimisticId: string,
  created: NoteResponseDto,
): NoteListCache | undefined {
  if (current === undefined) {
    return current;
  }
  const keepItem = (item: NoteResponseDto) => item.id !== optimisticId && item.id !== created.id;
  if (isInfiniteNotePages(current)) {
    const [firstPage, ...restPages] = current.pages;
    if (firstPage === undefined) {
      return current;
    }
    const nextPages: CursorNotePageResponseDto[] = [
      { ...firstPage, items: [created, ...firstPage.items.filter(keepItem)] },
    ];
    for (const page of restPages) {
      nextPages.push({ ...page, items: page.items.filter(keepItem) });
    }
    return {
      ...current,
      pages: nextPages,
    };
  }
  return { ...current, items: [created, ...current.items.filter(keepItem)] };
}

/** Updates a matching Note in place across every cached page. */
export function updateNoteInList(
  current: NoteListCache | undefined,
  updated: NoteResponseDto,
): NoteListCache | undefined {
  if (current === undefined) {
    return current;
  }
  const mapItem = (item: NoteResponseDto) => (item.id === updated.id ? updated : item);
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

/** Removes a deleted Note from every cached page. */
export function removeNoteFromList(
  current: NoteListCache | undefined,
  noteId: string,
): NoteListCache | undefined {
  if (current === undefined) {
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
