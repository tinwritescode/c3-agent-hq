import { z } from 'zod';

/**
 * Default page size applied whenever a caller omits or passes a non-positive limit.
 */
export const DEFAULT_LIMIT = 20;

/**
 * Maximum page size capping database latency and memory.
 */
export const MAX_LIMIT = 100;

/**
 * Thrown when a client supplies a malformed or corrupted opaque cursor token.
 */
export class InvalidCursorError extends Error {
  constructor(reason?: string) {
    super(reason ? `invalid pagination cursor: ${reason}` : 'invalid pagination cursor');
    this.name = 'InvalidCursorError';
  }
}

const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const GO_ZERO_TIME_MS = Date.parse('0001-01-01T00:00:00.000Z');

// Strict RFC 3339 timestamp with timezone offset (Z or ±HH:MM) and optional fractional seconds.
const cursorPayloadSchema = z.object({
  c: z.iso.datetime({ offset: true }),
  i: z.string().uuid(),
});

/**
 * Deterministic composite keyset position (created_at, id).
 * Serialized as opaque base64url JSON `{"c":"<RFC3339-UTC>","i":"<uuid>"}`
 * — byte-for-byte wire-compatible with Go C3's pagination.Cursor.
 *
 * `createdAtIso` preserves full PostgreSQL microsecond / Go nanosecond precision
 * so keyset comparisons never lose sub-millisecond digits through JS `Date`.
 */
export interface Cursor {
  readonly createdAt: Date;
  readonly createdAtIso: string;
  readonly id: string;
}

/**
 * Normalizes a requested page size into [1, MAX_LIMIT], defaulting to DEFAULT_LIMIT.
 */
export function clampLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) {
    return DEFAULT_LIMIT;
  }
  const floored = Math.floor(limit);
  if (floored > MAX_LIMIT) {
    return MAX_LIMIT;
  }
  return floored;
}

/**
 * Formats a UTC timestamp in canonical RFC 3339 Nano form matching Go's `time.RFC3339Nano`
 * (trailing fractional zeros and bare decimal points stripped, e.g. `.120000Z` -> `.12Z`,
 * `.000000Z` -> `Z`) while preserving full microsecond/nanosecond precision.
 */
export function formatRfc3339Utc(value: Date | string): string {
  const iso = typeof value === 'string' ? value : value.toISOString();
  return iso.replace(/(\.\d*?[1-9])0+Z$/, '$1Z').replace(/\.0+Z$/, 'Z');
}

/**
 * Serializes a (created_at, id) keyset position into an opaque URL-safe base64url cursor.
 * Accepts either a full-precision RFC 3339 UTC string or a `Date`.
 */
export function encodeCursor(createdAt: Date | string, id: string): string {
  const iso = formatRfc3339Utc(createdAt);
  const payload = JSON.stringify({
    c: iso,
    i: id,
  });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

/**
 * Parses an opaque base64url cursor back into a validated Cursor, preserving
 * full sub-millisecond timestamp precision in `createdAtIso`.
 */
export function decodeCursor(encoded: string): Cursor {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new InvalidCursorError('invalid base64');
  }

  let rawJson: string;
  try {
    rawJson = Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    throw new InvalidCursorError('invalid base64');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    throw new InvalidCursorError('invalid payload');
  }

  const validated = cursorPayloadSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new InvalidCursorError('missing keyset fields');
  }

  if (validated.data.i === NIL_UUID) {
    throw new InvalidCursorError('missing keyset fields');
  }

  const createdAt = new Date(validated.data.c);
  if (Number.isNaN(createdAt.getTime()) || createdAt.getTime() <= GO_ZERO_TIME_MS) {
    throw new InvalidCursorError('missing keyset fields');
  }

  return {
    createdAt,
    createdAtIso: validated.data.c,
    id: validated.data.i,
  };
}

/**
 * Standard keyset pagination envelope used across C3 list APIs (Google AIP-158 / Stripe style).
 */
export interface CursorPage<T> {
  readonly items: T[];
  readonly next_cursor?: string;
  readonly has_more: boolean;
  readonly limit: number;
}

/**
 * Applies the N+1 pagination pattern once (DRY):
 * Pass items queried with `LIMIT limit + 1`. When `items.length > limit`,
 * trims the sentinel row, sets `has_more: true`, and encodes `next_cursor`
 * from the last returned item (omitting `next_cursor` when `!has_more`).
 */
export function createCursorPage<T>(
  rows: readonly T[],
  limit: number,
  encode?: (item: T) => string,
): CursorPage<T> {
  const effectiveLimit = clampLimit(limit);
  const hasMore = rows.length > effectiveLimit;
  const items = hasMore ? rows.slice(0, effectiveLimit) : [...rows];

  const lastItem = items[items.length - 1];
  const nextCursor = hasMore && lastItem !== undefined && encode ? encode(lastItem) : undefined;

  if (nextCursor) {
    return {
      items,
      next_cursor: nextCursor,
      has_more: true,
      limit: effectiveLimit,
    };
  }

  return {
    items,
    has_more: hasMore,
    limit: effectiveLimit,
  };
}

/**
 * Standard offset/page-number envelope reserved for small, bounded admin tables.
 */
export interface OffsetPage<T> {
  readonly items: T[];
  readonly page: number;
  readonly limit: number;
  readonly total_items: number;
  readonly total_pages: number;
  readonly has_more: boolean;
}

export function createOffsetPage<T>(
  rows: readonly T[] | null | undefined,
  page: number,
  limit: number,
  totalItems: number,
): OffsetPage<T> {
  const effectivePage = !Number.isFinite(page) || page < 1 ? 1 : Math.floor(page);
  const effectiveLimit = clampLimit(limit);
  const items = rows ? [...rows] : [];
  const safeTotal = !Number.isFinite(totalItems) || totalItems < 0 ? 0 : Math.floor(totalItems);
  const totalPages = safeTotal > 0 ? Math.ceil(safeTotal / effectiveLimit) : 0;

  return {
    items,
    page: effectivePage,
    limit: effectiveLimit,
    total_items: safeTotal,
    total_pages: totalPages,
    has_more: effectivePage < totalPages,
  };
}
