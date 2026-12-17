import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  countCodePoints,
  isNoteId,
  MAX_NOTE_BODY_RUNES,
  MAX_NOTE_TITLE_RUNES,
  MAX_NOTE_VERSION,
} from '../domain/note.model';
import {
  isNoteImportJobId,
  MAX_NOTE_IMPORT_ITEMS,
  NOTE_IMPORT_JOB_STATUSES,
} from '../domain/note-import.model';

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
    message: 'String must contain at least 1 character(s)',
  })
  .refine((v) => countCodePoints(v) <= MAX_NOTE_TITLE_RUNES, {
    message: `String must contain at most ${MAX_NOTE_TITLE_RUNES} character(s)`,
  });

const bodyFieldSchema = z.string().refine((v) => countCodePoints(v) <= MAX_NOTE_BODY_RUNES, {
  message: `String must contain at most ${MAX_NOTE_BODY_RUNES} character(s)`,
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
  id: z.string().uuid().refine(isNoteId, { message: 'Invalid UUID' }).meta({
    description: 'Note UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
});

export class NoteIdParamDto extends createZodDto(noteIdParamSchema) {}

export const noteResponseSchema = z.object({
  id: z.string().uuid().meta({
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
  id: z.string().uuid().refine(isNoteImportJobId, { message: 'Invalid UUID' }).meta({
    description: 'Note import job UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
});

export class NoteImportJobIdParamDto extends createZodDto(noteImportJobIdParamSchema) {}

export const noteImportJobResponseSchema = z.object({
  id: z.string().uuid().meta({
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
