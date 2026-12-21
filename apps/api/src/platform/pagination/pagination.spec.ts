import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import {
  clampLimit,
  createCursorPage,
  createOffsetPage,
  DEFAULT_LIMIT,
  decodeCursor,
  encodeCursor,
  InvalidCursorError,
  MAX_LIMIT,
} from './pagination';

describe('pagination', () => {
  test('clampLimit normalizes out-of-range page sizes', () => {
    expect(clampLimit(0)).toBe(DEFAULT_LIMIT);
    expect(clampLimit(-5)).toBe(DEFAULT_LIMIT);
    expect(clampLimit(10)).toBe(10);
    expect(clampLimit(999)).toBe(MAX_LIMIT);
  });

  test('cursor round-trip, validation, and Go C3 wire compatibility', () => {
    const ts = new Date('2026-12-15T14:00:00.123Z');
    const id = '550e8400-e29b-41d4-a716-446655440000';

    const token = encodeCursor(ts, id);
    expect(token.length).toBeGreaterThan(0);

    const decoded = decodeCursor(token);
    expect(decoded.createdAt.getTime()).toBe(ts.getTime());
    expect(decoded.id).toBe(id);

    // Cursor literally produced by Go C3's pagination.EncodeCursor (example in Go handler.go).
    const goCursor =
      'eyJjIjoiMjAyNi0xMi0xNVQxNDowMDowMFoiLCJpIjoiNTUwZTg0MDAtZTI5Yi00MWQ0LWE3MTYtNDQ2NjU1NDQwMDAwIn0';
    const fromGo = decodeCursor(goCursor);
    expect(fromGo.createdAt.toISOString()).toBe('2026-12-15T14:00:00.000Z');
    expect(fromGo.createdAtIso).toBe('2026-12-15T14:00:00Z');
    expect(fromGo.id).toBe(id);

    // Preserves microsecond precision in createdAtIso.
    const microCursor = encodeCursor('2026-12-15T14:00:00.123456Z', id);
    expect(decodeCursor(microCursor).createdAtIso).toBe('2026-12-15T14:00:00.123456Z');

    // Accepts Unix epoch 0; rejects non-RFC3339 strings and Go zero time 0001-01-01T00:00:00Z.
    const epochCursor = encodeCursor('1970-01-01T00:00:00Z', id);
    expect(decodeCursor(epochCursor).createdAt.getTime()).toBe(0);

    const badDateCursor = Buffer.from(JSON.stringify({ c: '1', i: id }), 'utf8').toString(
      'base64url',
    );
    expect(() => decodeCursor(badDateCursor)).toThrow(InvalidCursorError);

    const goZeroCursor = Buffer.from(
      JSON.stringify({ c: '0001-01-01T00:00:00Z', i: id }),
      'utf8',
    ).toString('base64url');
    expect(() => decodeCursor(goZeroCursor)).toThrow(InvalidCursorError);

    expect(() => decodeCursor('!!!not-base64!!!')).toThrow(InvalidCursorError);
    expect(() => decodeCursor('e30')).toThrow(InvalidCursorError); // "{}" missing fields
  });

  test('createCursorPage applies N+1 sentinel trimming', () => {
    interface Row {
      id: string;
      createdAt: Date;
    }
    const base = Date.parse('2026-12-15T10:00:00.000Z');
    const rows: Row[] = [
      { id: randomUUID(), createdAt: new Date(base) },
      { id: randomUUID(), createdAt: new Date(base + 1_000) },
      { id: randomUUID(), createdAt: new Date(base + 2_000) },
    ];

    const page1 = createCursorPage(rows, 2, (r) => encodeCursor(r.createdAt, r.id));
    expect(page1.items).toHaveLength(2);
    expect(page1.has_more).toBe(true);
    expect(page1.limit).toBe(2);
    expect(page1.next_cursor).toBeDefined();

    const cur = decodeCursor(page1.next_cursor ?? '');
    const secondRow = rows[1];
    expect(secondRow).toBeDefined();
    if (secondRow) {
      expect(cur.id).toBe(secondRow.id);
    }

    const page2 = createCursorPage(rows.slice(2), 2, (r) => encodeCursor(r.createdAt, r.id));
    expect(page2.items).toHaveLength(1);
    expect(page2.has_more).toBe(false);
    expect(page2.next_cursor).toBeUndefined();
  });

  test('createOffsetPage computes totals and handles empty slices safely', () => {
    const page = createOffsetPage(['a', 'b'], 1, 2, 5);
    expect(page.page).toBe(1);
    expect(page.limit).toBe(2);
    expect(page.total_items).toBe(5);
    expect(page.total_pages).toBe(3);
    expect(page.has_more).toBe(true);

    const last = createOffsetPage(['e'], 3, 2, 5);
    expect(last.has_more).toBe(false);

    const empty = createOffsetPage<string>(null, 0, 0, 0);
    expect(empty.items).toEqual([]);
    expect(empty.page).toBe(1);
    expect(empty.limit).toBe(DEFAULT_LIMIT);
    expect(empty.total_pages).toBe(0);
    expect(empty.has_more).toBe(false);
  });
});
