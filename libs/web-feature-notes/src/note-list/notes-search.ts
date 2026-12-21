import type { NoteResponseDto } from '@c3/api-contract';
import { z } from 'zod';

export const NOTE_SORTS = ['newest', 'oldest', 'title'] as const;
export type NoteSort = (typeof NOTE_SORTS)[number];
export const DEFAULT_NOTE_SORT: NoteSort = 'newest';

const queryParamSchema = z
  .union([z.string(), z.number().transform(String)])
  .optional()
  .transform((value) => value?.trim() ?? '')
  .catch('');

const sortParamSchema = z
  .enum(NOTE_SORTS)
  .optional()
  .transform((value) => value ?? DEFAULT_NOTE_SORT)
  .catch(DEFAULT_NOTE_SORT);

/** URL search params for `/notes`. Invalid or missing values fall back to defaults. */
export const notesSearchSchema = z.object({
  q: queryParamSchema,
  sort: sortParamSchema,
});

export type NotesSearch = z.infer<typeof notesSearchSchema>;

export const DEFAULT_NOTES_SEARCH: NotesSearch = {
  q: '',
  sort: DEFAULT_NOTE_SORT,
};

/** Omits defaults so `/notes` stays clean when no search or custom sort is active. */
export function toNotesSearchParams(search: NotesSearch): {
  readonly q?: string;
  readonly sort?: NoteSort;
} {
  const q = search.q.trim();
  return {
    ...(q === '' ? {} : { q }),
    ...(search.sort === DEFAULT_NOTE_SORT ? {} : { sort: search.sort }),
  };
}

/** Deduplicates pages by Note id (keeping the newest copy) and applies search + sort. */
export function filterAndSortNotes(
  pages: readonly { readonly items: readonly NoteResponseDto[] }[],
  search: NotesSearch,
  locale: string,
): NoteResponseDto[] {
  const byId = new Map<string, NoteResponseDto>();
  for (const page of pages) {
    for (const note of page.items) {
      byId.set(note.id, note);
    }
  }
  const needle = search.q.trim().toLocaleLowerCase(locale);
  const filtered =
    needle === ''
      ? [...byId.values()]
      : [...byId.values()].filter(
          (note) =>
            note.title.toLocaleLowerCase(locale).includes(needle) ||
            note.body.toLocaleLowerCase(locale).includes(needle),
        );

  return filtered.toSorted((a, b) => compareNotes(a, b, search.sort, locale));
}

function compareNotes(
  a: NoteResponseDto,
  b: NoteResponseDto,
  sort: NoteSort,
  locale: string,
): number {
  switch (sort) {
    case 'newest':
      return compareCreatedAtDesc(a, b);
    case 'oldest':
      return compareCreatedAtDesc(b, a);
    case 'title': {
      const byTitle = a.title.localeCompare(b.title, locale, { sensitivity: 'base' });
      return byTitle !== 0 ? byTitle : compareCreatedAtDesc(a, b);
    }
    default: {
      const _exhaustive: never = sort;
      throw new Error(`unhandled note sort: ${String(_exhaustive)}`);
    }
  }
}

function compareCreatedAtDesc(a: NoteResponseDto, b: NoteResponseDto): number {
  const diff = compareIsoTimestamps(b.created_at, a.created_at);
  if (diff !== 0) {
    return diff;
  }
  return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
}

/** Compares RFC 3339 UTC timestamps accurately down to sub-millisecond fractional digits. */
function compareIsoTimestamps(a: string, b: string): number {
  const msA = Date.parse(a);
  const msB = Date.parse(b);
  if (Number.isFinite(msA) && Number.isFinite(msB) && msA !== msB) {
    return msA - msB;
  }
  const fracA = fractionalDigits(a);
  const fracB = fractionalDigits(b);
  if (fracA !== fracB) {
    return fracA < fracB ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function fractionalDigits(iso: string): string {
  const match = /\.(\d+)/.exec(iso);
  return (match?.[1] ?? '').padEnd(9, '0').slice(0, 9);
}
