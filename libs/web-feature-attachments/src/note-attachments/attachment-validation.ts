import type { PresignAttachmentDto } from '@c3/api-contract';
import { zPresignAttachmentDto } from '@c3/api-contract/zod';

import {
  ATTACHMENT_FILE_ACCEPT,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_ATTACHMENTS_PER_NOTE,
} from './attachment-constants';

export { ATTACHMENT_FILE_ACCEPT, MAX_ATTACHMENT_SIZE_BYTES, MAX_ATTACHMENTS_PER_NOTE };

export type AllowedAttachmentContentType = PresignAttachmentDto['content_type'];

export const ALLOWED_ATTACHMENT_MIME_TYPES: readonly AllowedAttachmentContentType[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
];

const EXTENSION_MIME_MAP: Readonly<Record<string, AllowedAttachmentContentType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
};

export function isImageContentType(contentType: AllowedAttachmentContentType): boolean {
  return contentType.startsWith('image/');
}

/**
 * Resolves a browser File's MIME type, stripping `;charset=...` parameters and falling back
 * to the file extension only when the browser reports an empty `file.type`.
 */
export function resolveFileContentType(file: File): string {
  const raw = file.type.split(';')[0]?.trim().toLowerCase() ?? '';
  if (raw !== '') {
    return raw;
  }
  const lowerName = file.name.toLowerCase();
  for (const [ext, mime] of Object.entries(EXTENSION_MIME_MAP)) {
    if (lowerName.endsWith(ext)) {
      return mime;
    }
  }
  return '';
}

export type AttachmentValidationFailure =
  | { readonly kind: 'too-many' }
  | { readonly kind: 'unsupported-type'; readonly filename: string }
  | { readonly kind: 'empty-file'; readonly filename: string }
  | { readonly kind: 'too-large'; readonly filename: string };

export interface ValidatedFile {
  readonly file: File;
  readonly body: PresignAttachmentDto;
}

export type AttachmentValidationResult =
  | { readonly ok: true; readonly files: readonly ValidatedFile[] }
  | { readonly ok: false; readonly failure: AttachmentValidationFailure };

/**
 * Validates selected files against the Attachment limits (10 MB per file, 10 per Note,
 * png/jpeg/webp/gif/pdf/txt) and the generated `zPresignAttachmentDto` schema.
 */
export function validateAttachmentSelection(
  files: readonly File[],
  existingCount: number,
): AttachmentValidationResult {
  if (existingCount + files.length > MAX_ATTACHMENTS_PER_NOTE) {
    return { ok: false, failure: { kind: 'too-many' } };
  }

  const validated: ValidatedFile[] = [];
  for (const file of files) {
    const contentType = resolveFileContentType(file);
    if (!ALLOWED_ATTACHMENT_MIME_TYPES.some((allowed) => allowed === contentType)) {
      return { ok: false, failure: { kind: 'unsupported-type', filename: file.name } };
    }
    if (file.size <= 0) {
      return { ok: false, failure: { kind: 'empty-file', filename: file.name } };
    }
    if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
      return { ok: false, failure: { kind: 'too-large', filename: file.name } };
    }

    const parsed = zPresignAttachmentDto.safeParse({
      filename: file.name,
      content_type: contentType,
      size_bytes: file.size,
    });
    if (!parsed.success) {
      return { ok: false, failure: { kind: 'unsupported-type', filename: file.name } };
    }

    validated.push({ file, body: parsed.data });
  }

  return { ok: true, files: validated };
}
