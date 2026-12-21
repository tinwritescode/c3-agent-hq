import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import {
  ALLOWED_ATTACHMENT_CONTENT_TYPES,
  ATTACHMENT_STATUSES,
} from '../../attachment/domain/attachment.model';
import {
  isNoteImportJobId,
  MAX_NOTE_IMPORT_ITEMS,
  NOTE_IMPORT_JOB_STATUSES,
} from '../domain/note-import.model';
import {
  countCodePoints,
  isNoteId,
  MAX_NOTE_BODY_RUNES,
  MAX_NOTE_TITLE_RUNES,
  MAX_NOTE_VERSION,
} from '../domain/note.model';

/**
 * Intentional defense-in-depth boundary schemas:
 * These schemas reuse `MAX_NOTE_TITLE_RUNES`, `MAX_NOTE_BODY_RUNES`, `countCodePoints`,
 * and `isNoteId` from `note.model.ts` (single source of truth) to drive OpenAPI 3.1
 * documentation and HTTP 422 Problem Details, while `NoteService` enforces the same
 * domain invariants for non-HTTP callers.
 */
const titleFieldSchema = z
  .string()
  .refine((v) => countCodePoints(v) >= 1, {
    error: 'String must contain at least 1 character(s)',
  })
  .refine((v) => countCodePoints(v) <= MAX_NOTE_TITLE_RUNES, {
    error: `String must contain at most ${MAX_NOTE_TITLE_RUNES} character(s)`,
  });

const bodyFieldSchema = z.string().refine((v) => countCodePoints(v) <= MAX_NOTE_BODY_RUNES, {
  error: `String must contain at most ${MAX_NOTE_BODY_RUNES} character(s)`,
});

export const createNoteBodySchema = z.strictObject({
  title: titleFieldSchema.meta({
    description: 'Short title of the note',
    example: 'Master NestJS SoC',
    minLength: 1,
    maxLength: MAX_NOTE_TITLE_RUNES,
  }),
  body: bodyFieldSchema.optional().default('').meta({
    description: 'Optional markdown or text body',
    example: 'Use battle-tested libraries behind clean seams.',
    maxLength: MAX_NOTE_BODY_RUNES,
  }),
});

export class CreateNoteDto extends createZodDto(createNoteBodySchema) {}

export const updateNoteBodySchema = z.strictObject({
  title: titleFieldSchema.optional().meta({
    description: 'Optional new title; omit to keep existing title',
    example: 'Updated Title',
    minLength: 1,
    maxLength: MAX_NOTE_TITLE_RUNES,
  }),
  body: bodyFieldSchema.optional().meta({
    description: 'Optional new body; omit to keep existing body',
    example: 'Updated body content.',
    maxLength: MAX_NOTE_BODY_RUNES,
  }),
  version: z.number().int().min(1).max(MAX_NOTE_VERSION).optional().meta({
    description:
      'Optional fallback version when If-Match header is not sent (returns 409 Conflict on mismatch)',
    example: 1,
  }),
});

export class UpdateNoteDto extends createZodDto(updateNoteBodySchema) {}

export const listNotesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(20).meta({
    description: 'Maximum number of notes to return per page (1-100)',
    example: 20,
  }),
  cursor: z.string().optional().default('').meta({
    description: 'Opaque next_cursor token returned by the previous page',
  }),
});

export class ListNotesQueryDto extends createZodDto(listNotesQuerySchema) {}

export const noteIdParamSchema = z.object({
  id: z.uuid().refine(isNoteId, { error: 'Invalid UUID' }).meta({
    description: 'Note UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
});

export class NoteIdParamDto extends createZodDto(noteIdParamSchema) {}

export const noteResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique note UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
    example: 'demo',
  }),
  title: z.string().meta({
    description: 'Short title of the note',
    example: 'Master NestJS SoC',
  }),
  body: z.string().meta({
    description: 'Optional markdown or plain-text body',
    example: 'Use battle-tested libraries behind clean seams.',
  }),
  version: z.number().int().meta({
    description: 'Monotonic optimistic concurrency version',
    example: 1,
  }),
  created_at: z.string().meta({
    description: 'UTC creation timestamp',
    example: '2026-12-15T14:00:00Z',
  }),
  updated_at: z.string().meta({
    description: 'UTC last update timestamp',
    example: '2026-12-15T14:00:00Z',
  }),
});

export class NoteResponseDto extends createZodDto(noteResponseSchema) {}

export const cursorNotePageResponseSchema = z.object({
  items: z.array(noteResponseSchema).meta({
    description: 'Items in the current page',
  }),
  next_cursor: z.string().optional().meta({
    description: 'Opaque cursor to pass as ?cursor=... to fetch the next page',
    example:
      'eyJjIjoiMjAyNi0xMi0xNVQxNDowMDowMFoiLCJpIjoiNTUwZTg0MDAtZTI5Yi00MWQ0LWE3MTYtNDQ2NjU1NDQwMDAwIn0',
  }),
  has_more: z.boolean().meta({
    description: 'True when at least one additional page exists',
  }),
  limit: z.number().int().meta({
    description: 'Effective page size applied to this request',
    example: 20,
  }),
});

export class CursorNotePageResponseDto extends createZodDto(cursorNotePageResponseSchema) {}

export const createNoteImportBodySchema = z.strictObject({
  items: z
    .array(createNoteBodySchema)
    .min(1)
    .max(MAX_NOTE_IMPORT_ITEMS)
    .meta({
      description: `Batch of notes to enqueue for async bulk COPY import by go-engine (1-${MAX_NOTE_IMPORT_ITEMS} items)`,
    }),
});

export class CreateNoteImportDto extends createZodDto(createNoteImportBodySchema) {}

export const noteImportJobIdParamSchema = z.object({
  id: z.uuid().refine(isNoteImportJobId, { error: 'Invalid UUID' }).meta({
    description: 'Note import job UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
});

export class NoteImportJobIdParamDto extends createZodDto(noteImportJobIdParamSchema) {}

export const noteImportJobResponseSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique import job UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
    example: 'demo',
  }),
  status: z.enum(NOTE_IMPORT_JOB_STATUSES).meta({
    description: 'Outbox job lifecycle state updated by the Go worker pool',
    example: 'pending',
  }),
  total_items: z.number().int().meta({
    description: 'Total number of notes queued in this import batch',
    example: 100,
  }),
  imported_count: z.number().int().meta({
    description: 'Number of notes atomically copied into PostgreSQL via pgx.CopyFrom',
    example: 100,
  }),
  error_message: z.string().optional().meta({
    description: 'Validation or execution error detail when status is failed',
  }),
  created_at: z.string().meta({
    description: 'UTC timestamp when the import job was enqueued',
    example: '2026-12-17T14:00:00Z',
  }),
  started_at: z.string().nullable().meta({
    description: 'UTC timestamp when a Go worker claimed the job (null while pending)',
    example: null,
  }),
  completed_at: z.string().nullable().meta({
    description: 'UTC timestamp when the job completed or failed (null until terminal)',
    example: null,
  }),
  updated_at: z.string().meta({
    description: 'UTC timestamp of the last job status update',
    example: '2026-12-17T14:00:00Z',
  }),
});

export class NoteImportJobResponseDto extends createZodDto(noteImportJobResponseSchema) {}

export const noteCreatedEventSchema = z.object({
  type: z.literal('note.created').meta({
    description: 'Note Event emitted when a Note is created',
    example: 'note.created',
  }),
  note: noteResponseSchema,
});

export const noteUpdatedEventSchema = z.object({
  type: z.literal('note.updated').meta({
    description: 'Note Event emitted when a Note is updated to a new Note Version',
    example: 'note.updated',
  }),
  note: noteResponseSchema,
});

export const noteDeletedEventSchema = z.object({
  type: z.literal('note.deleted').meta({
    description: 'Note Event emitted when a Note is deleted',
    example: 'note.deleted',
  }),
  note_id: z.uuid().meta({
    description: 'UUID of the deleted Note',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
});

export const noteEventAttachmentSchema = z.object({
  id: z.uuid().meta({
    description: 'Unique attachment UUID',
    example: '660e8400-e29b-41d4-a716-446655440000',
  }),
  note_id: z.uuid().meta({
    description: 'UUID of the Note this Attachment belongs to',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
  owner_id: z.string().meta({
    description: 'Authenticated owner subject identifier',
    example: 'demo',
  }),
  filename: z.string().meta({
    description: 'Original filename of the attachment',
    example: 'diagram.png',
  }),
  content_type: z.enum(ALLOWED_ATTACHMENT_CONTENT_TYPES).meta({
    description: 'Verified MIME type of the attachment',
    example: 'image/png',
  }),
  size_bytes: z.number().int().meta({
    description: 'Verified size in bytes',
    example: 24576,
  }),
  status: z.enum(ATTACHMENT_STATUSES).meta({
    description: 'Attachment lifecycle state (ready when emitted)',
    example: 'ready',
  }),
  created_at: z.string().meta({
    description: 'UTC timestamp when the upload was presigned',
    example: '2026-12-21T12:00:00Z',
  }),
  confirmed_at: z.string().nullable().meta({
    description: 'UTC timestamp when the stored object was verified and marked ready',
    example: '2026-12-21T12:00:02Z',
  }),
  updated_at: z.string().meta({
    description: 'UTC last update timestamp',
    example: '2026-12-21T12:00:02Z',
  }),
});

export const attachmentAddedEventSchema = z.object({
  type: z.literal('attachment.added').meta({
    description: 'Note Event emitted when an Attachment is verified and confirmed ready',
    example: 'attachment.added',
  }),
  attachment: noteEventAttachmentSchema,
});

export const attachmentRemovedEventSchema = z.object({
  type: z.literal('attachment.removed').meta({
    description: 'Note Event emitted when an Attachment is removed from a Note',
    example: 'attachment.removed',
  }),
  note_id: z.uuid().meta({
    description: 'UUID of the Note the removed Attachment belonged to',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
  attachment_id: z.uuid().meta({
    description: 'UUID of the removed Attachment',
    example: '660e8400-e29b-41d4-a716-446655440000',
  }),
});

export const importFinishedEventSchema = z.object({
  type: z.literal('import.finished').meta({
    description: 'Note Event emitted when a background Note Import Job completes or fails',
    example: 'import.finished',
  }),
  job: noteImportJobResponseSchema,
});

export const noteEventSchema = z.discriminatedUnion('type', [
  noteCreatedEventSchema,
  noteUpdatedEventSchema,
  noteDeletedEventSchema,
  attachmentAddedEventSchema,
  attachmentRemovedEventSchema,
  importFinishedEventSchema,
]);

export const NoteEventDto = createZodDto(noteEventSchema);
Object.defineProperty(NoteEventDto, 'name', { value: 'NoteEventDto' });
