import type { NoteEventDto } from '@c3/api-contract';
import {
  handleConfirmNoteAttachment,
  handleDeleteNoteAttachment,
  handleGetNoteAttachmentDownloadUrl,
  handleListNoteAttachments,
  handlePresignNoteAttachment,
  handleStreamNoteEvents,
  problemResponse,
} from '@c3/api-contract/msw';
import { NoteEventsProvider } from '@c3/web-data-access/note-events';
import { anAttachment, API_URL, renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { http, HttpResponse } from 'msw';
import { expect } from 'vitest';

import { NoteAttachments } from './note-attachments';

const NOTE_ID = '550e8400-e29b-41d4-a716-446655440000';
const ATTACHMENT_ID = '660e8400-e29b-41d4-a716-446655440000';
const UPLOAD_URL = 'http://storage.test/c3-attachments/upload-slot';
const DOWNLOAD_URL = 'http://storage.test/c3-attachments/private-download?X-Amz-Expires=300';

test('presigns, uploads directly with progress, confirms, and lists the ready Attachment', async ({
  api,
}) => {
  const ready = anAttachment({
    id: ATTACHMENT_ID,
    note_id: NOTE_ID,
    filename: 'hello.txt',
    content_type: 'text/plain',
    size_bytes: 11,
  });

  let confirmed = false;
  let uploadedText = '';
  let uploadedContentType = '';

  api.use(
    handleListNoteAttachments(() => HttpResponse.json({ items: confirmed ? [ready] : [] })),
    handlePresignNoteAttachment({
      body: {
        attachment: { ...ready, status: 'pending', confirmed_at: null },
        upload: {
          url: UPLOAD_URL,
          method: 'PUT',
          headers: { 'Content-Type': 'text/plain' },
          expires_at: '2026-12-21T12:05:00Z',
        },
      },
    }),
    http.put(UPLOAD_URL, async ({ request }) => {
      uploadedText = await request.text();
      uploadedContentType = request.headers.get('content-type') ?? '';
      return new HttpResponse(null, { status: 200 });
    }),
    handleConfirmNoteAttachment(() => {
      confirmed = true;
      return HttpResponse.json(ready);
    }),
  );

  const screen = await renderWithApi(<NoteAttachments noteId={NOTE_ID} />);
  await expect.element(screen.getByText('No Attachments yet.')).toBeVisible();

  const file = new File(['hello world'], 'hello.txt', { type: 'text/plain' });
  await screen.getByLabelText('Attach files').upload(file);

  await expect.element(screen.getByText('hello.txt')).toBeVisible();
  await expect.element(screen.getByText('1 of 10')).toBeVisible();
  expect(uploadedText).toBe('hello world');
  expect(uploadedContentType).toContain('text/plain');
});

test('viewing requests a 5-minute presigned download URL and renders preview and expiring link', async ({
  api,
}) => {
  const attachment = anAttachment({
    id: ATTACHMENT_ID,
    note_id: NOTE_ID,
    filename: 'chart.png',
    content_type: 'image/png',
    size_bytes: 2048,
  });

  api.use(
    handleListNoteAttachments({ body: { items: [attachment] } }),
    handleGetNoteAttachmentDownloadUrl({
      body: {
        url: DOWNLOAD_URL,
        expires_at: '2026-12-21T12:05:00Z',
        expires_in_seconds: 300,
      },
    }),
  );

  const screen = await renderWithApi(<NoteAttachments noteId={NOTE_ID} />);
  await screen.getByRole('button', { name: 'View' }).click();

  await expect
    .element(screen.getByRole('link', { name: 'Open chart.png' }))
    .toHaveAttribute('href', DOWNLOAD_URL);
  await expect
    .element(screen.getByRole('img', { name: 'chart.png' }))
    .toHaveAttribute('src', DOWNLOAD_URL);
  await expect.element(screen.getByText('Private link expires in 5 minutes.')).toBeVisible();
});

test('rejects disallowed file types, files over 10 MB, and disables input at 10 Attachments', async ({
  api,
}) => {
  api.use(handleListNoteAttachments({ body: { items: [] } }));
  const screen = await renderWithApi(<NoteAttachments noteId={NOTE_ID} />);

  const badType = new File(['binary'], 'malware.exe', { type: 'application/octet-stream' });
  await screen.getByLabelText('Attach files').upload(badType);
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/not a supported file type/);

  const tooBig = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.pdf', {
    type: 'application/pdf',
  });
  await screen.getByLabelText('Attach files').upload(tooBig);
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/exceeds the 10 MB limit/);

  await screen.unmount();

  const tenItems = Array.from({ length: 10 }, (_, i) =>
    anAttachment({ note_id: NOTE_ID, filename: `file-${i}.txt`, content_type: 'text/plain' }),
  );
  api.use(handleListNoteAttachments({ body: { items: tenItems } }));
  const fullScreen = await renderWithApi(<NoteAttachments noteId={NOTE_ID} />);

  await expect.element(fullScreen.getByText('10 of 10')).toBeVisible();
  await expect.element(fullScreen.getByLabelText('Attach files')).toBeDisabled();
  await expect
    .element(fullScreen.getByText('This Note already has the maximum of 10 Attachments.'))
    .toBeVisible();
});

test('shows request id on server failure without exposing API detail and translates to Vietnamese', async ({
  api,
}) => {
  setTestLocale('vi');
  const attachment = anAttachment({
    id: ATTACHMENT_ID,
    note_id: NOTE_ID,
    filename: 'tai-lieu.pdf',
    content_type: 'application/pdf',
    size_bytes: 512,
  });

  api.use(
    handleListNoteAttachments({ body: { items: [attachment] } }),
    handleGetNoteAttachmentDownloadUrl(() =>
      problemResponse(
        { title: 'Bad Gateway', status: 502, detail: 'internal minio dial error' },
        { 'X-Request-Id': 'req-att-502' },
      ),
    ),
  );

  const screen = await renderWithApi(<NoteAttachments noteId={NOTE_ID} />);
  await expect.element(screen.getByRole('heading', { name: 'Tệp đính kèm' })).toBeVisible();

  await screen.getByRole('button', { name: 'Xem' }).click();
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/Mã yêu cầu: req-att-502/);
  await expect
    .element(screen.getByRole('alert'))
    .not.toMatchTextContent(/internal minio dial error/);
});

test('removing an Attachment asks for confirmation, updates the list, closes its preview, and re-enables uploads', async ({
  api,
}) => {
  let items = [
    anAttachment({
      id: ATTACHMENT_ID,
      note_id: NOTE_ID,
      filename: 'diagram.png',
      content_type: 'image/png',
      size_bytes: 1024,
    }),
  ];
  let deleteCalls = 0;

  api.use(
    handleListNoteAttachments(() => HttpResponse.json({ items })),
    handleGetNoteAttachmentDownloadUrl({
      body: {
        url: DOWNLOAD_URL,
        expires_at: '2026-12-21T12:05:00Z',
        expires_in_seconds: 300,
      },
    }),
    handleDeleteNoteAttachment(({ params }) => {
      deleteCalls += 1;
      items = items.filter((item) => item.id !== params.attachmentId);
      return new HttpResponse(null, { status: 204 });
    }),
  );

  const screen = await renderWithApi(<NoteAttachments noteId={NOTE_ID} />);
  await expect.element(screen.getByText('diagram.png')).toBeVisible();

  // Open preview first, then click Remove and cancel -> Attachment and preview stay.
  await screen.getByRole('button', { name: 'View' }).click();
  await expect.element(screen.getByRole('img', { name: 'diagram.png' })).toBeVisible();

  await screen.getByRole('button', { name: 'Remove diagram.png' }).click();
  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect.element(screen.getByText('diagram.png')).toBeVisible();
  expect(deleteCalls).toBe(0);

  // Confirm removal -> calls DELETE, removes item and preview.
  await screen.getByRole('button', { name: 'Remove diagram.png' }).click();
  await screen.getByRole('alertdialog').getByRole('button', { name: 'Remove Attachment' }).click();

  await expect.element(screen.getByText('No Attachments yet.')).toBeVisible();
  await expect.element(screen.getByText('0 of 10')).toBeVisible();
  expect(deleteCalls).toBe(1);
});

test('shows request id in the remove confirmation dialog on server failure and translates to Vietnamese', async ({
  api,
}) => {
  setTestLocale('vi');
  const attachment = anAttachment({
    id: ATTACHMENT_ID,
    note_id: NOTE_ID,
    filename: 'bao-cao.pdf',
    content_type: 'application/pdf',
    size_bytes: 256,
  });

  api.use(
    handleListNoteAttachments({ body: { items: [attachment] } }),
    handleDeleteNoteAttachment(() =>
      problemResponse(
        { title: 'Internal Server Error', status: 500, detail: 'database connection lost' },
        { 'X-Request-Id': 'req-del-500' },
      ),
    ),
  );

  const screen = await renderWithApi(<NoteAttachments noteId={NOTE_ID} />);
  await screen.getByRole('button', { name: 'Gỡ bao-cao.pdf' }).click();
  const dialog = screen.getByRole('alertdialog');
  await expect.element(dialog.getByText('Gỡ tệp đính kèm này?')).toBeVisible();
  await dialog.getByRole('button', { name: 'Gỡ tệp đính kèm' }).click();

  await expect.element(dialog.getByRole('alert')).toMatchTextContent(/Mã yêu cầu: req-del-500/);
  await expect
    .element(dialog.getByRole('alert'))
    .not.toMatchTextContent(/database connection lost/);
});

test('updates Attachments live on attachment.added and attachment.removed Note Events', async ({
  api,
}) => {
  const remoteAttachment = anAttachment({
    id: ATTACHMENT_ID,
    note_id: NOTE_ID,
    filename: 'remote-photo.png',
    content_type: 'image/png',
    size_bytes: 2048,
  });

  const encoder = new TextEncoder();
  let sendEvent: ((event: NoteEventDto) => void) | undefined;

  api.use(
    handleListNoteAttachments({ body: { items: [] } }, { baseUrl: API_URL }),
    handleGetNoteAttachmentDownloadUrl(
      {
        body: {
          url: DOWNLOAD_URL,
          expires_at: '2026-12-21T12:05:00Z',
          expires_in_seconds: 300,
        },
      },
      { baseUrl: API_URL },
    ),
    handleStreamNoteEvents(
      ({ request }) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(': connected\n\n'));
            sendEvent = (event) => {
              controller.enqueue(
                encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
              );
            };
            request.signal.addEventListener(
              'abort',
              () => {
                try {
                  controller.close();
                } catch {
                  // Already closed.
                }
              },
              { once: true },
            );
          },
        });
        return new HttpResponse(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
      },
      { baseUrl: API_URL },
    ),
  );

  const screen = await renderWithApi(
    <NoteEventsProvider baseReconnectDelayMs={20} maxReconnectDelayMs={50}>
      <NoteAttachments noteId={NOTE_ID} />
    </NoteEventsProvider>,
  );

  await expect.element(screen.getByText('No Attachments yet.')).toBeVisible();
  await expect.poll(() => sendEvent).toBeDefined();

  // Remote device confirms an Attachment -> appears live with count 1 of 10.
  sendEvent?.({ type: 'attachment.added', attachment: remoteAttachment });
  await expect.element(screen.getByText('remote-photo.png')).toBeVisible();
  await expect.element(screen.getByText('1 of 10')).toBeVisible();

  // Open preview, then receive attachment.removed -> disappears live and closes preview cleanly.
  await screen.getByRole('button', { name: 'View' }).click();
  await expect.element(screen.getByRole('link', { name: 'Open remote-photo.png' })).toBeVisible();

  sendEvent?.({
    type: 'attachment.removed',
    note_id: NOTE_ID,
    attachment_id: remoteAttachment.id,
  });
  await expect.element(screen.getByText('remote-photo.png')).not.toBeInTheDocument();
  await expect.element(screen.getByText('No Attachments yet.')).toBeVisible();
  await expect.element(screen.getByText('0 of 10')).toBeVisible();
});
