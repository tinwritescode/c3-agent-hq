import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { countCodePoints, isNoteId } from '../../note/domain/note.model';
import {
  ALLOWED_ATTACHMENT_CONTENT_TYPES,
  ATTACHMENT_STATUSES,
  DOWNLOAD_URL_TTL_SECONDS,
  isAttachmentId,
  isValidAttachmentFilename,
  MAX_ATTACHMENT_FILENAME_RUNES,
  MAX_ATTACHMENT_SIZE_BYTES,
  MIN_ATTACHMENT_SIZE_BYTES,
} from '../domain/attachment.model';

export const attachmentNoteIdParamSchema = z.object({
  noteId: z.uuid().refine(isNoteId, { error: 'Invalid UUID' }).meta({
    description: 'Note UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
});

export class AttachmentNoteIdParamDto extends createZodDto(attachmentNoteIdParamSchema) {}

export const attachmentIdParamSchema = z.object({
  noteId: z.uuid().refine(isNoteId, { error: 'Invalid UUID' }).meta({
    description: 'Note UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  }),
  attachmentId: z.uuid().refine(isAttachmentId, { error: 'Invalid UUID' }).meta({
    description: 'Attachment UUID',
    example: '660e8400-e29b-41d4-a716-446655440000',
  }),
});

export class AttachmentIdParamDto extends createZodDto(attachmentIdParamSchema) {}

export const presignAttachmentBodySchema = z.strictObject({
  filename: z
    .string()
    .refine((v) => countCodePoints(v.trim()) >= 1, {
      error: 'Filename is required',
    })
    .refine((v) => countCodePoints(v.trim()) <= MAX_ATTACHMENT_FILENAME_RUNES, {
      error: `Filename must be at most ${MAX_ATTACHMENT_FILENAME_RUNES} characters`,
    })
    .refine((v) => isValidAttachmentFilename(v), {
      error: 'Filename must not contain path separators or control characters',
    })
    .meta({
      description: 'Original filename of the attachment',
      example: 'diagram.png',
      minLength: 1,
      maxLength: MAX_ATTACHMENT_FILENAME_RUNES,
    }),
  content_type: z.enum(ALLOWED_ATTACHMENT_CONTENT_TYPES).meta({
    description: 'Allowed MIME type for the attachment',
    example: 'image/png',
  }),
  size_bytes: z
    .number()
    .int()
    .min(MIN_ATTACHMENT_SIZE_BYTES)
    .max(MAX_ATTACHMENT_SIZE_BYTES)
    .meta({
      description: `Declared file size in bytes (${MIN_ATTACHMENT_SIZE_BYTES} to ${MAX_ATTACHMENT_SIZE_BYTES})`,
      example: 24576,
      minimum: MIN_ATTACHMENT_SIZE_BYTES,
      maximum: MAX_ATTACHMENT_SIZE_BYTES,
    }),
});

export class PresignAttachmentDto extends createZodDto(presignAttachmentBodySchema) {}

export const attachmentResponseSchema = z.object({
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
    description: 'Attachment lifecycle state (pending until confirmed, then ready)',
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

export class AttachmentResponseDto extends createZodDto(attachmentResponseSchema) {}

export const attachmentListResponseSchema = z.object({
  items: z.array(attachmentResponseSchema).meta({
    description: 'Ready Attachments belonging to the Note, oldest first',
  }),
});

export class AttachmentListResponseDto extends createZodDto(attachmentListResponseSchema) {}

export const presignedUploadTargetSchema = z.object({
  url: z.url().meta({
    description: 'Short-lived presigned PUT URL for uploading file bytes directly to storage',
    example: 'http://localhost:9000/c3-attachments/attachments/note/att?X-Amz-Signature=...',
  }),
  method: z.literal('PUT').meta({
    description: 'HTTP method to use when uploading bytes directly to storage',
    example: 'PUT',
  }),
  headers: z.record(z.string(), z.string()).meta({
    description: 'HTTP headers the browser must send with the PUT request',
    example: { 'Content-Type': 'image/png' },
  }),
  expires_at: z.string().meta({
    description: 'UTC timestamp when the presigned upload URL expires',
    example: '2026-12-21T12:05:00Z',
  }),
});

export const presignAttachmentResponseSchema = z.object({
  attachment: attachmentResponseSchema,
  upload: presignedUploadTargetSchema,
});

export class PresignAttachmentResponseDto extends createZodDto(presignAttachmentResponseSchema) {}

export const attachmentDownloadUrlResponseSchema = z.object({
  url: z.url().meta({
    description: 'Short-lived presigned GET URL valid for 5 minutes',
    example: 'http://localhost:9000/c3-attachments/attachments/note/att?X-Amz-Signature=...',
  }),
  expires_at: z.string().meta({
    description: 'UTC timestamp when the presigned download URL expires',
    example: '2026-12-21T12:05:00Z',
  }),
  expires_in_seconds: z.number().int().meta({
    description: 'Lifetime of the presigned download URL in seconds',
    example: DOWNLOAD_URL_TTL_SECONDS,
  }),
});

export class AttachmentDownloadUrlResponseDto extends createZodDto(
  attachmentDownloadUrlResponseSchema,
) {}
