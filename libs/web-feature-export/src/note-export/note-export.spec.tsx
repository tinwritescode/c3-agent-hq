import { handleExportNotesCsv, problemResponse } from '@c3/api-contract/msw';
import { ApiProvider } from '@c3/web-data-access/api-client';
import { createTestClients, renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { HttpResponse } from 'msw';
import { expect } from 'vitest';
import { render } from 'vitest-browser-react';

import { NoteExport } from './note-export';

const encoder = new TextEncoder();

test('streams chunks with live progress and triggers a CSV download', async ({ api }) => {
  let releaseSecondChunk: (() => void) | undefined;
  const secondChunkGate = new Promise<void>((resolve) => {
    releaseSecondChunk = resolve;
  });

  const chunk1 =
    'id,owner_id,title,body,version,created_at,updated_at\n' +
    '550e8400-e29b-41d4-a716-446655440001,alice,Groceries,Milk and eggs,1,2026-12-21T00:00:00Z,2026-12-21T00:00:00Z\n';
  const chunk2 =
    '550e8400-e29b-41d4-a716-446655440002,alice,"Ideas, ""Quoted""","Line 1\nLine 2",2,2026-12-21T00:01:00Z,2026-12-21T00:01:00Z\n';

  api.use(
    handleExportNotesCsv(() => {
      const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        async start(controller) {
          controller.enqueue(encoder.encode(chunk1));
          await secondChunkGate;
          controller.enqueue(encoder.encode(chunk2));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="notes.csv"',
        },
      });
    }),
  );

  const downloads: Array<{ readonly blob: Blob; readonly filename: string }> = [];
  const screen = await renderWithApi(
    <NoteExport
      cleanupDelayMs={50}
      onDownload={(blob, filename) => {
        downloads.push({ blob, filename });
      }}
    />,
  );

  await screen.getByRole('button', { name: 'Export CSV' }).click();

  // Live progress updates after chunk 1 while chunk 2 is still blocked.
  await expect.element(screen.getByText(/Exporting 1 Note \(/)).toBeVisible();
  await expect
    .element(screen.getByRole('progressbar', { name: 'Note Export progress' }))
    .toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
  expect(downloads).toHaveLength(0);

  releaseSecondChunk?.();

  await expect.element(screen.getByText(/Note Export downloaded \(2 Notes,/)).toBeVisible();
  expect(downloads).toHaveLength(1);
  expect(downloads[0]?.filename).toBe('notes.csv');
  expect(await downloads[0]?.blob.text()).toBe(`${chunk1}${chunk2}`);
});

test('cancelling an in-flight export aborts the request and downloads nothing', async ({ api }) => {
  const chunk1 =
    'id,owner_id,title,body,version,created_at,updated_at\n' +
    '550e8400-e29b-41d4-a716-446655440001,alice,Groceries,Milk,1,2026-12-21T00:00:00Z,2026-12-21T00:00:00Z\n';

  api.use(
    handleExportNotesCsv(() => {
      const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) {
          controller.enqueue(encoder.encode(chunk1));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/csv; charset=utf-8' },
      });
    }),
  );

  const { api: client } = createTestClients();
  let requestSignal: AbortSignal | undefined;
  client.interceptors.request.use((request) => {
    requestSignal = request.signal;
    return request;
  });

  let downloadCount = 0;
  const screen = await render(
    <ApiProvider client={client}>
      <NoteExport
        onDownload={() => {
          downloadCount += 1;
        }}
      />
    </ApiProvider>,
  );

  await screen.getByRole('button', { name: 'Export CSV' }).click();
  await expect.element(screen.getByText(/Exporting 1 Note \(/)).toBeVisible();
  expect(requestSignal?.aborted).toBe(false);

  await screen.getByRole('button', { name: 'Cancel' }).click();

  await expect.element(screen.getByText('Note Export cancelled.')).toBeVisible();
  expect(requestSignal?.aborted).toBe(true);
  expect(downloadCount).toBe(0);
  await expect.element(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
});

test('shows a live countdown when the API returns 429 and re-enables export afterwards', async ({
  api,
}) => {
  let attempts = 0;
  const csv =
    'id,owner_id,title,body,version,created_at,updated_at\n' +
    '550e8400-e29b-41d4-a716-446655440001,alice,Recovered,After 429,1,2026-12-21T00:00:00Z,2026-12-21T00:00:00Z\n';

  api.use(
    handleExportNotesCsv(() => {
      attempts += 1;
      if (attempts === 1) {
        return problemResponse(
          {
            status: 429,
            title: 'Too Many Requests',
            detail: 'rate limit exceeded',
          },
          { 'Retry-After': '2' },
        );
      }
      return new Response(csv, {
        status: 200,
        headers: { 'Content-Type': 'text/csv; charset=utf-8' },
      });
    }),
  );

  const downloads: string[] = [];
  const screen = await renderWithApi(
    <NoteExport
      countdownTickMs={50}
      cleanupDelayMs={50}
      onDownload={(blob) => {
        void blob.text().then((text) => downloads.push(text));
      }}
    />,
  );

  await screen.getByRole('button', { name: 'Export CSV' }).click();

  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent('Too many export requests. Try again in 2 seconds.');
  await expect.element(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();

  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent('Too many export requests. Try again in 1 second.');

  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent('You can start a Note Export again now.');
  await expect.element(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled();

  await screen.getByRole('button', { name: 'Export CSV' }).click();
  await expect.element(screen.getByText(/Note Export downloaded \(1 Note,/)).toBeVisible();
  expect(attempts).toBe(2);
});

test('shows the request id and hides API detail on a 5xx failure', async ({ api }) => {
  api.use(
    handleExportNotesCsv(() =>
      problemResponse({
        status: 502,
        title: 'Bad Gateway',
        detail: 'internal go-engine host leaked',
      }),
    ),
  );

  const screen = await renderWithApi(<NoteExport />);

  await screen.getByRole('button', { name: 'Export CSV' }).click();

  await expect
    .element(
      screen.getByText(
        'Something went wrong on our side while streaming the Note Export. Please try again.',
      ),
    )
    .toBeVisible();
  await expect.element(screen.getByText(/Request ID:/)).toBeVisible();
  await expect.element(screen.getByText(/internal go-engine host leaked/)).not.toBeInTheDocument();
});

test('shows a network error with request id when the server cannot be reached', async ({ api }) => {
  api.use(handleExportNotesCsv(() => HttpResponse.error()));

  const screen = await renderWithApi(<NoteExport />);

  await screen.getByRole('button', { name: 'Export CSV' }).click();

  await expect
    .element(
      screen.getByText('We could not reach the server. Check your connection and try again.'),
    )
    .toBeVisible();
  await expect.element(screen.getByText(/Request ID:/)).toBeVisible();
});

test('shows Vietnamese labels and glossary terms when locale is vi', async ({ api }) => {
  setTestLocale('vi');
  api.use(
    handleExportNotesCsv(
      () =>
        new Response('id,owner_id,title,body,version,created_at,updated_at\n', {
          status: 200,
          headers: { 'Content-Type': 'text/csv; charset=utf-8' },
        }),
    ),
  );

  const screen = await renderWithApi(<NoteExport cleanupDelayMs={50} onDownload={() => {}} />);

  await expect.element(screen.getByRole('button', { name: 'Xuất CSV' })).toBeVisible();
  await screen.getByRole('button', { name: 'Xuất CSV' }).click();
  await expect
    .element(screen.getByText(/Đã tải xuống bản xuất ghi chú \(0 ghi chú,/))
    .toBeVisible();
});
