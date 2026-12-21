import { formatRfc3339Utc } from '../../../platform/pagination/pagination';

import {
  countCodePoints,
  isUuid,
  MAX_NOTE_BODY_RUNES,
  MAX_NOTE_TITLE_RUNES,
  NoteDomainError,
  type OwnerId,
} from './note.model';

export const MAX_NOTE_IMPORT_ITEMS = 5000;

/**
 * Branded UUID identifier for a NoteImportJob row in the Postgres Outbox table.
 * Constructed strictly via the verifying type guard `isNoteImportJobId`.
 */
export type NoteImportJobId = string & { readonly __brand: 'NoteImportJobId' };

export function isNoteImportJobId(value: string): value is NoteImportJobId {
  return isUuid(value);
}

export function parseNoteImportJobId(raw: string): NoteImportJobId {
  const trimmed = raw.trim();
  if (!isNoteImportJobId(trimmed)) {
    throw new Error('note import job id must be a valid UUID');
  }
  return trimmed;
}

export const NOTE_IMPORT_JOB_STATUSES = ['pending', 'processing', 'completed', 'failed'] as const;

export type NoteImportJobStatus = (typeof NOTE_IMPORT_JOB_STATUSES)[number];

export function isNoteImportJobStatus(value: string): value is NoteImportJobStatus {
  return (
    value === 'pending' || value === 'processing' || value === 'completed' || value === 'failed'
  );
}

export interface NoteImportItem {
  readonly title: string;
  readonly body: string;
}

/**
 * Pure domain entity representing an async bulk note import job processed by `go-engine`.
 */
export interface NoteImportJob {
  readonly id: NoteImportJobId;
  readonly ownerId: OwnerId;
  readonly status: NoteImportJobStatus;
  readonly totalItems: number;
  readonly importedCount: number;
  readonly errorMessage: string;
  readonly createdAt: Date;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly updatedAt: Date;
  readonly createdAtIso?: string;
  readonly startedAtIso?: string | null;
  readonly completedAtIso?: string | null;
  readonly updatedAtIso?: string;
}

export interface NoteImportJobJson {
  readonly id: string;
  readonly owner_id: string;
  readonly status: NoteImportJobStatus;
  readonly total_items: number;
  readonly imported_count: number;
  readonly error_message?: string;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly updated_at: string;
}

export function toNoteImportJobJson(job: NoteImportJob): NoteImportJobJson {
  const startedAt =
    job.startedAtIso !== undefined
      ? job.startedAtIso === null
        ? null
        : formatRfc3339Utc(job.startedAtIso)
      : job.startedAt === null
        ? null
        : formatRfc3339Utc(job.startedAt);

  const completedAt =
    job.completedAtIso !== undefined
      ? job.completedAtIso === null
        ? null
        : formatRfc3339Utc(job.completedAtIso)
      : job.completedAt === null
        ? null
        : formatRfc3339Utc(job.completedAt);

  const base: NoteImportJobJson = {
    id: job.id,
    owner_id: job.ownerId,
    status: job.status,
    total_items: job.totalItems,
    imported_count: job.importedCount,
    created_at: formatRfc3339Utc(job.createdAtIso ?? job.createdAt),
    started_at: startedAt,
    completed_at: completedAt,
    updated_at: formatRfc3339Utc(job.updatedAtIso ?? job.updatedAt),
  };

  if (job.errorMessage !== '') {
    return { ...base, error_message: job.errorMessage };
  }
  return base;
}

export class NoteImportNotFoundError extends NoteDomainError {
  readonly kind = 'not_found' as const;
  constructor() {
    super('note import job not found');
    this.name = 'NoteImportNotFoundError';
  }
}

export class InvalidNoteImportBatchError extends NoteDomainError {
  readonly kind = 'invalid_import_batch' as const;
  constructor(message: string) {
    super(message);
    this.name = 'InvalidNoteImportBatchError';
  }
}

/**
 * Validates and normalizes bulk import items against the single-source-of-truth
 * note invariants (`MAX_NOTE_TITLE_RUNES`, `MAX_NOTE_BODY_RUNES`, `MAX_NOTE_IMPORT_ITEMS`).
 */
export function validateNoteImportItems(
  items: readonly { readonly title: string; readonly body?: string }[],
): readonly [NoteImportItem, ...NoteImportItem[]] {
  if (items.length === 0) {
    throw new InvalidNoteImportBatchError('import batch must contain at least 1 note');
  }
  if (items.length > MAX_NOTE_IMPORT_ITEMS) {
    throw new InvalidNoteImportBatchError(
      `import batch must contain at most ${MAX_NOTE_IMPORT_ITEMS} notes`,
    );
  }

  const normalized: NoteImportItem[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const raw = items[i];
    if (!raw) {
      continue;
    }
    const title = raw.title.trim();
    const titleRunes = countCodePoints(title);
    if (titleRunes < 1 || titleRunes > MAX_NOTE_TITLE_RUNES) {
      throw new InvalidNoteImportBatchError(
        `items[${i}].title must be between 1 and ${MAX_NOTE_TITLE_RUNES} characters`,
      );
    }
    const body = (raw.body ?? '').trim();
    if (countCodePoints(body) > MAX_NOTE_BODY_RUNES) {
      throw new InvalidNoteImportBatchError(
        `items[${i}].body must be at most ${MAX_NOTE_BODY_RUNES} characters`,
      );
    }
    normalized.push({ title, body });
  }

  const [first, ...rest] = normalized;
  if (!first) {
    throw new InvalidNoteImportBatchError('import batch must contain at least 1 note');
  }
  return [first, ...rest];
}
