import type {
  AttachmentResponseDto,
  CursorNotePageResponseDto,
  NoteImportJobResponseDto,
  NoteResponseDto,
} from '@c3/api-contract';

/** A Note as the API returns it; pass the fields the test is about. */
export function aNote(fields: Partial<NoteResponseDto> = {}): NoteResponseDto {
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

/** One page of the Notes list; the last one unless `page` says there is more. */
export function aNotePage(
  items: NoteResponseDto[],
  page: Partial<CursorNotePageResponseDto> = {},
): CursorNotePageResponseDto {
  return { items, has_more: false, limit: 20, ...page };
}

/** A Note Import Job as the API returns it; pass the fields the test is about. */
export function aNoteImportJob(
  fields: Partial<NoteImportJobResponseDto> = {},
): NoteImportJobResponseDto {
  return {
    id: crypto.randomUUID(),
    owner_id: 'owner-1',
    status: 'pending',
    total_items: 2,
    imported_count: 0,
    created_at: '2026-01-01T09:00:00.000Z',
    started_at: null,
    completed_at: null,
    updated_at: '2026-01-01T09:00:00.000Z',
    ...fields,
  };
}

/** An Attachment as the API returns it; pass the fields the test is about. */
export function anAttachment(fields: Partial<AttachmentResponseDto> = {}): AttachmentResponseDto {
  return {
    id: crypto.randomUUID(),
    note_id: crypto.randomUUID(),
    owner_id: 'owner-1',
    filename: 'diagram.png',
    content_type: 'image/png',
    size_bytes: 1024,
    status: 'ready',
    created_at: '2026-01-01T09:00:00.000Z',
    confirmed_at: '2026-01-01T09:00:01.000Z',
    updated_at: '2026-01-01T09:00:01.000Z',
    ...fields,
  };
}
