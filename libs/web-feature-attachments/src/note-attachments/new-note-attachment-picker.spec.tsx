import type { NoteResponseDto } from '@c3/api-contract';
import { handleConfirmNoteAttachment, handlePresignNoteAttachment } from '@c3/api-contract/msw';
import { anAttachment, aNote, renderWithApi, test } from '@c3/web-data-access/testing';
import { http, HttpResponse } from 'msw';
import { expect, vi } from 'vitest';

import { NewNoteAttachmentPicker } from './new-note-attachment-picker';

const NOTE_ID = '550e8400-e29b-41d4-a716-446655440000';
const ATTACHMENT_ID = '660e8400-e29b-41d4-a716-446655440000';
const UPLOAD_URL = 'http://storage.test/c3-attachments/new-note-slot';

test('saves the Note first, then uploads and confirms the Attachment', async ({ api }) => {
  const order: string[] = [];
  const savedNote = aNote({ id: NOTE_ID, title: 'New Note' });
  const ready = anAttachment({
    id: ATTACHMENT_ID,
    note_id: NOTE_ID,
    filename: 'receipt.txt',
    content_type: 'text/plain',
    size_bytes: 5,
  });

  api.use(
    handlePresignNoteAttachment(() => {
      order.push('presign');
      return HttpResponse.json(
        {
          attachment: { ...ready, status: 'pending', confirmed_at: null },
          upload: {
            url: UPLOAD_URL,
            method: 'PUT',
            headers: { 'Content-Type': 'text/plain' },
            expires_at: '2026-12-21T12:05:00Z',
          },
        },
        { status: 201 },
      );
    }),
    http.put(UPLOAD_URL, () => {
      order.push('put');
      return new HttpResponse(null, { status: 200 });
    }),
    handleConfirmNoteAttachment(() => {
      order.push('confirm');
      return HttpResponse.json(ready);
    }),
  );

  const onAttached = vi.fn<(noteId: string) => void>();
  const saveNoteFirst = vi.fn<() => Promise<NoteResponseDto | undefined>>(async () => {
    order.push('save-note');
    return savedNote;
  });

  const screen = await renderWithApi(
    <NewNoteAttachmentPicker
      saveNoteFirst={saveNoteFirst}
      isSavingNote={false}
      onAttached={onAttached}
    />,
  );

  const file = new File(['hello'], 'receipt.txt', { type: 'text/plain' });
  await screen.getByLabelText('Attach files').upload(file);

  await expect.poll(() => onAttached.mock.calls).toEqual([[NOTE_ID]]);
  expect(order).toEqual(['save-note', 'presign', 'put', 'confirm']);
});

test('does not save the Note when the selected file fails validation', async () => {
  const saveNoteFirst = vi.fn<() => Promise<NoteResponseDto | undefined>>(async () =>
    aNote({ id: NOTE_ID }),
  );
  const screen = await renderWithApi(
    <NewNoteAttachmentPicker saveNoteFirst={saveNoteFirst} isSavingNote={false} />,
  );

  const invalid = new File(['bad'], 'script.js', { type: 'application/javascript' });
  await screen.getByLabelText('Attach files').upload(invalid);

  await expect.element(screen.getByRole('alert')).toMatchTextContent(/not a supported file type/);
  expect(saveNoteFirst).not.toHaveBeenCalled();
});
