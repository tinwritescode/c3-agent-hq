import type { NoteResponseDto } from '@c3/api-contract';
import { describe, expect, test } from 'vitest';

import {
  DEFAULT_NOTE_SORT,
  filterAndSortNotes,
  notesSearchSchema,
  toNotesSearchParams,
} from './notes-search';

function note(fields: Partial<NoteResponseDto> = {}): NoteResponseDto {
  return {
    id: crypto.randomUUID(),
    owner_id: 'owner-1',
    title: 'A Note',
    body: '',
    version: 1,
    created_at: '2026-01-01T09:00:00.000Z',
    updated_at: '2026-01-01T09:00:00.000Z',
    ...fields,
  };
}

describe('notesSearchSchema', () => {
  test('accepts valid search and sort params', () => {
    expect(notesSearchSchema.parse({ q: '  milk  ', sort: 'oldest' })).toEqual({
      q: 'milk',
      sort: 'oldest',
    });
  });

  test('coerces numeric query params that TanStack Router parses as numbers', () => {
    expect(notesSearchSchema.parse({ q: 2026 })).toEqual({
      q: '2026',
      sort: DEFAULT_NOTE_SORT,
    });
  });

  test('falls back to defaults for missing or invalid values', () => {
    expect(notesSearchSchema.parse({})).toEqual({ q: '', sort: 'newest' });
    expect(notesSearchSchema.parse({ q: ['bad'], sort: 'bogus' })).toEqual({
      q: '',
      sort: 'newest',
    });
    expect(notesSearchSchema.parse({ q: { nested: true }, sort: 42 })).toEqual({
      q: '',
      sort: 'newest',
    });
  });

  test('strips default values when building URL search params', () => {
    expect(toNotesSearchParams({ q: '', sort: 'newest' })).toEqual({});
    expect(toNotesSearchParams({ q: 'groceries', sort: 'newest' })).toEqual({ q: 'groceries' });
    expect(toNotesSearchParams({ q: '', sort: 'title' })).toEqual({ sort: 'title' });
    expect(toNotesSearchParams({ q: 'milk', sort: 'oldest' })).toEqual({
      q: 'milk',
      sort: 'oldest',
    });
  });
});

describe('filterAndSortNotes', () => {
  const older = note({
    id: '11111111-1111-4111-8111-111111111111',
    title: 'Zebra',
    body: 'First note',
    created_at: '2026-01-01T10:00:00.123456Z',
  });
  const newer = note({
    id: '22222222-2222-4222-8222-222222222222',
    title: 'Alpha',
    body: 'Milk and eggs',
    created_at: '2026-01-01T10:00:00.123789Z',
  });

  test('sorts newest first with sub-millisecond precision and supports oldest and title', () => {
    expect(
      filterAndSortNotes([{ items: [older, newer] }], { q: '', sort: 'newest' }, 'en').map(
        (n) => n.title,
      ),
    ).toEqual(['Alpha', 'Zebra']);

    expect(
      filterAndSortNotes([{ items: [newer, older] }], { q: '', sort: 'oldest' }, 'en').map(
        (n) => n.title,
      ),
    ).toEqual(['Zebra', 'Alpha']);

    expect(
      filterAndSortNotes([{ items: [older, newer] }], { q: '', sort: 'title' }, 'en').map(
        (n) => n.title,
      ),
    ).toEqual(['Alpha', 'Zebra']);
  });

  test('matches title or body case-insensitively and deduplicates across pages', () => {
    const updatedOlder = { ...older, body: 'Milk updated' };
    const result = filterAndSortNotes(
      [{ items: [older] }, { items: [updatedOlder, newer] }],
      { q: 'MILK', sort: 'newest' },
      'en',
    );
    expect(result.map((n) => n.id)).toEqual([newer.id, older.id]);
    expect(result[1]?.body).toBe('Milk updated');
  });
});
