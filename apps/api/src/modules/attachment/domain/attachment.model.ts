import { formatRfc3339Utc } from '../../../platform/pagination/pagination';
import { countCodePoints, isUuid, type NoteId, type OwnerId } from '../../note/domain/note.model';

export const MIN_ATTACHMENT_SIZE_BYTES = 1;
export const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_NOTE = 10;
export const MAX_ATTACHMENT_FILENAME_RUNES = 255;

export const UPLOAD_URL_TTL_SECONDS = 300;
export const DOWNLOAD_URL_TTL_SECONDS = 300;

export const PENDING_ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_ATTACHMENT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
export const DEFAULT_PENDING_CLEANUP_BATCH_SIZE = 100;

export const ALLOWED_ATTACHMENT_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
] as const;

export type AttachmentContentType = (typeof ALLOWED_ATTACHMENT_CONTENT_TYPES)[number];

export const ATTACHMENT_STATUSES = ['pending', 'ready'] as const;

export type AttachmentStatus = (typeof ATTACHMENT_STATUSES)[number];

export type AttachmentId = string & { readonly __brand: 'AttachmentId' };

export function isAttachmentId(value: string): value is AttachmentId {
  return isUuid(value);
}

export function parseAttachmentId(raw: string): AttachmentId {
  const trimmed = raw.trim();
  if (!isAttachmentId(trimmed)) {
    throw new Error('attachment id must be a valid UUID');
  }
  return trimmed;
}

export function isAttachmentStatus(value: string): value is AttachmentStatus {
  return ATTACHMENT_STATUSES.some((status) => status === value);
}

/**
 * Strips MIME parameters (e.g. `text/plain; charset=utf-8` -> `text/plain`) and lowercases.
 */
export function normalizeContentType(raw: string): string {
  const [mediaType = ''] = raw.split(';');
  return mediaType.trim().toLowerCase();
}

export function isAllowedAttachmentContentType(value: string): value is AttachmentContentType {
  return ALLOWED_ATTACHMENT_CONTENT_TYPES.some((allowed) => allowed === value);
}

export function isValidAttachmentFilename(value: string): boolean {
  const trimmed = value.trim();
  const len = countCodePoints(trimmed);
  if (len < 1 || len > MAX_ATTACHMENT_FILENAME_RUNES) {
    return false;
  }
  if (trimmed === '.' || trimmed === '..') {
    return false;
  }
  for (const ch of trimmed) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || ch === '/' || ch === '\\') {
      return false;
    }
  }
  return true;
}

/**
 * Builds a Content-Disposition header value safe against header injection.
 */
export function formatInlineContentDisposition(filename: string): string {
  const safe = filename.replace(/["\\\r\n]/g, '_');
  const encoded = encodeURIComponent(filename);
  return `inline; filename="${safe}"; filename*=UTF-8''${encoded}`;
}

export function buildAttachmentStorageKey(noteId: NoteId, attachmentId: AttachmentId): string {
  return `attachments/${noteId}/${attachmentId}`;
}

export type AttachmentDomainErrorKind =
  | 'not_found'
  | 'invalid_filename'
  | 'invalid_content_type'
  | 'invalid_size'
  | 'limit_exceeded'
  | 'object_missing'
  | 'object_invalid'
  | 'aborted'
  | 'storage_unavailable';

export abstract class AttachmentDomainError extends Error {
  abstract readonly kind: AttachmentDomainErrorKind;
}

export class AttachmentNotFoundError extends AttachmentDomainError {
  readonly kind = 'not_found' as const;
  constructor() {
    super('attachment not found');
    this.name = 'AttachmentNotFoundError';
  }
}

export class InvalidAttachmentFilenameError extends AttachmentDomainError {
  readonly kind = 'invalid_filename' as const;
  constructor() {
    super(
      `attachment filename must be 1 to ${MAX_ATTACHMENT_FILENAME_RUNES} characters without path separators`,
    );
    this.name = 'InvalidAttachmentFilenameError';
  }
}

export class InvalidAttachmentContentTypeError extends AttachmentDomainError {
  readonly kind = 'invalid_content_type' as const;
  constructor() {
    super(`attachment content type must be one of: ${ALLOWED_ATTACHMENT_CONTENT_TYPES.join(', ')}`);
    this.name = 'InvalidAttachmentContentTypeError';
  }
}

export class InvalidAttachmentSizeError extends AttachmentDomainError {
  readonly kind = 'invalid_size' as const;
  constructor() {
    super(
      `attachment size must be between ${MIN_ATTACHMENT_SIZE_BYTES} and ${MAX_ATTACHMENT_SIZE_BYTES} bytes`,
    );
    this.name = 'InvalidAttachmentSizeError';
  }
}

export class AttachmentLimitExceededError extends AttachmentDomainError {
  readonly kind = 'limit_exceeded' as const;
  constructor() {
    super(`a note may have at most ${MAX_ATTACHMENTS_PER_NOTE} attachments`);
    this.name = 'AttachmentLimitExceededError';
  }
}

export class AttachmentObjectMissingError extends AttachmentDomainError {
  readonly kind = 'object_missing' as const;
  constructor() {
    super('uploaded object was not found in storage');
    this.name = 'AttachmentObjectMissingError';
  }
}

export class AttachmentObjectInvalidError extends AttachmentDomainError {
  readonly kind = 'object_invalid' as const;
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentObjectInvalidError';
  }
}

export class AttachmentAbortedError extends AttachmentDomainError {
  readonly kind = 'aborted' as const;
  constructor(message = 'request timeout exceeded') {
    super(message);
    this.name = 'AttachmentAbortedError';
  }
}

export class AttachmentStorageUnavailableError extends AttachmentDomainError {
  readonly kind = 'storage_unavailable' as const;
  constructor(message = 'object storage is unavailable') {
    super(message);
    this.name = 'AttachmentStorageUnavailableError';
  }
}

export interface Attachment {
  readonly id: AttachmentId;
  readonly noteId: NoteId;
  readonly ownerId: OwnerId;
  readonly storageKey: string;
  readonly filename: string;
  readonly contentType: AttachmentContentType;
  readonly sizeBytes: number;
  readonly status: AttachmentStatus;
  readonly createdAt: Date;
  readonly confirmedAt: Date | null;
  readonly updatedAt: Date;
  readonly createdAtIso?: string;
  readonly confirmedAtIso?: string | null;
  readonly updatedAtIso?: string;
}

export interface AttachmentJson {
  readonly id: string;
  readonly note_id: string;
  readonly owner_id: string;
  readonly filename: string;
  readonly content_type: AttachmentContentType;
  readonly size_bytes: number;
  readonly status: AttachmentStatus;
  readonly created_at: string;
  readonly confirmed_at: string | null;
  readonly updated_at: string;
}

export function toAttachmentJson(attachment: Attachment): AttachmentJson {
  const confirmedAt =
    attachment.confirmedAtIso !== undefined
      ? attachment.confirmedAtIso === null
        ? null
        : formatRfc3339Utc(attachment.confirmedAtIso)
      : attachment.confirmedAt === null
        ? null
        : formatRfc3339Utc(attachment.confirmedAt);

  return {
    id: attachment.id,
    note_id: attachment.noteId,
    owner_id: attachment.ownerId,
    filename: attachment.filename,
    content_type: attachment.contentType,
    size_bytes: attachment.sizeBytes,
    status: attachment.status,
    created_at: formatRfc3339Utc(attachment.createdAtIso ?? attachment.createdAt),
    confirmed_at: confirmedAt,
    updated_at: formatRfc3339Utc(attachment.updatedAtIso ?? attachment.updatedAt),
  };
}
