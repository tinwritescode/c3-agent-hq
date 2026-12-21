import { type Cursor, formatRfc3339Utc } from '../../../platform/pagination/pagination';

export const MAX_NOTE_TITLE_RUNES = 120;
export const MAX_NOTE_BODY_RUNES = 5000;
export const MAX_NOTE_VERSION = 2_147_483_647;

/**
 * Counts Unicode code points (runes) rather than UTF-8 bytes or UTF-16 code units,
 * matching Go C3's `utf8.RuneCountInString` 1:1. Shared by both the HTTP DTO layer
 * and the transport-agnostic NoteService (single source of truth).
 */
export function countCodePoints(value: string): number {
  return Array.from(value).length;
}

/**
 * Branded UUID identifier for a Note entity.
 * Constructed strictly via the verifying type guard `isNoteId` (never via `as`).
 */
export type NoteId = string & { readonly __brand: 'NoteId' };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export function isNoteId(value: string): value is NoteId {
  return isUuid(value);
}

export function parseNoteId(raw: string): NoteId {
  const trimmed = raw.trim();
  if (!isNoteId(trimmed)) {
    throw new Error('note id must be a valid UUID');
  }
  return trimmed;
}

/**
 * Branded owner subject identifier scoping note reads and mutations (BOLA/IDOR boundary).
 * Constructed strictly via the verifying type guard `isOwnerId` (never via `as`).
 */
export type OwnerId = string & { readonly __brand: 'OwnerId' };

export function isOwnerId(value: string): value is OwnerId {
  return value.length > 0 && value.trim() === value;
}

export function parseOwnerId(raw: string): OwnerId {
  const trimmed = raw.trim();
  if (!isOwnerId(trimmed)) {
    throw new InvalidNoteOwnerError();
  }
  return trimmed;
}

/**
 * Pure domain errors for the Note slice — ZERO NestJS, HTTP, JWT, or Prisma imports.
 * Discriminated by `kind` so transport adapters map them exhaustively.
 */
export type NoteDomainErrorKind =
  | 'not_found'
  | 'invalid_owner'
  | 'invalid_title'
  | 'invalid_body'
  | 'empty_update'
  | 'invalid_version'
  | 'invalid_import_batch'
  | 'conflict'
  | 'aborted'
  | 'upstream_error';

export abstract class NoteDomainError extends Error {
  abstract readonly kind: NoteDomainErrorKind;
}

export class NoteNotFoundError extends NoteDomainError {
  readonly kind = 'not_found' as const;
  constructor() {
    super('note not found');
    this.name = 'NoteNotFoundError';
  }
}

export class InvalidNoteOwnerError extends NoteDomainError {
  readonly kind = 'invalid_owner' as const;
  constructor() {
    super('note owner is required');
    this.name = 'InvalidNoteOwnerError';
  }
}

export class InvalidNoteTitleError extends NoteDomainError {
  readonly kind = 'invalid_title' as const;
  constructor() {
    super(`note title must be between 1 and ${MAX_NOTE_TITLE_RUNES} characters`);
    this.name = 'InvalidNoteTitleError';
  }
}

export class InvalidNoteBodyError extends NoteDomainError {
  readonly kind = 'invalid_body' as const;
  constructor() {
    super(`note body must be at most ${MAX_NOTE_BODY_RUNES} characters`);
    this.name = 'InvalidNoteBodyError';
  }
}

export class EmptyNoteUpdateError extends NoteDomainError {
  readonly kind = 'empty_update' as const;
  constructor() {
    super('at least one of title or body must be provided');
    this.name = 'EmptyNoteUpdateError';
  }
}

export class InvalidNoteVersionError extends NoteDomainError {
  readonly kind = 'invalid_version' as const;
  constructor() {
    super(`note version must be an integer between 1 and ${MAX_NOTE_VERSION}`);
    this.name = 'InvalidNoteVersionError';
  }
}

export class NoteConflictError extends NoteDomainError {
  readonly kind = 'conflict' as const;
  constructor() {
    super('note was modified concurrently; refresh and retry');
    this.name = 'NoteConflictError';
  }
}

export class RequestAbortedError extends NoteDomainError {
  readonly kind = 'aborted' as const;
  constructor(message = 'request timeout exceeded') {
    super(message);
    this.name = 'RequestAbortedError';
  }
}

/**
 * Optional cancellation context threaded from transport layers down to persistence
 * so PostgreSQL cancels in-flight queries when REQUEST_TIMEOUT expires.
 */
export interface OperationCancellation {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

/**
 * Core domain entity.
 * Optional `createdAtIso` / `updatedAtIso` preserve full PostgreSQL microsecond precision
 * when hydrated from PostgreSQL so keyset pagination cursors never truncate sub-millisecond digits.
 */
export interface Note {
  readonly id: NoteId;
  readonly ownerId: OwnerId;
  readonly title: string;
  readonly body: string;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdAtIso?: string;
  readonly updatedAtIso?: string;
}

export interface NoteJson {
  readonly id: string;
  readonly owner_id: string;
  readonly title: string;
  readonly body: string;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export function toNoteJson(note: Note): NoteJson {
  return {
    id: note.id,
    owner_id: note.ownerId,
    title: note.title,
    body: note.body,
    version: note.version,
    created_at: formatRfc3339Utc(note.createdAtIso ?? note.createdAt),
    updated_at: formatRfc3339Utc(note.updatedAtIso ?? note.updatedAt),
  };
}

export interface CreateNoteInput {
  readonly ownerId: OwnerId;
  readonly title: string;
  readonly body?: string | undefined;
}

/**
 * Constructive discriminated union for RFC 9110 optimistic-concurrency preconditions.
 * Impossible combinations (e.g. wildcard + specific versions, or empty version list)
 * cannot be constructed at compile time.
 */
export type NoteVersionPrecondition =
  | { readonly kind: 'any' }
  | { readonly kind: 'versions'; readonly versions: readonly [number, ...number[]] };

/**
 * Partial PATCH inputs with RFC 9110 optimistic concurrency control.
 * Undefined `title` or `body` preserves the existing stored value.
 */
export interface UpdateNoteInput {
  readonly id: NoteId;
  readonly ownerId: OwnerId;
  readonly title?: string | undefined;
  readonly body?: string | undefined;
  readonly precondition: NoteVersionPrecondition;
}

export interface ListNotesQuery {
  readonly ownerId: OwnerId;
  readonly fetchLimit: number;
  readonly after?: Cursor | undefined;
}
