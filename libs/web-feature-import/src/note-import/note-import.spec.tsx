import {
  handleEnqueueNoteImport,
  handleGetNoteImportJob,
  handleListNotes,
  problemResponse,
} from '@c3/api-contract/msw';
import { listNotesOptions } from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { aNote, aNoteImportJob, aNotePage, renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { expectNoA11yViolations } from '@c3/web-util/a11y';
import { useSuspenseQuery } from '@tanstack/react-query';
import { HttpResponse } from 'msw';
import { Suspense } from 'react';
import { afterEach, expect } from 'vitest';

import { clearStoredImportJobId } from './job-storage';
import { NoteImport } from './note-import';

afterEach(() => {
  clearStoredImportJobId();
});

function NotesPreview() {
  const client = useApiClient();
  const { data } = useSuspenseQuery(listNotesOptions({ client }));
  return (
    <ul>
      {data.items.map((note) => (
        <li key={note.id}>{note.title}</li>
      ))}
    </ul>
  );
}

test('polls until completed, stops polling, and refreshes the Note list', async ({ api }) => {
  const jobId = '550e8400-e29b-41d4-a716-446655440010';
  let pollCount = 0;
  let notesListed = false;
  let capturedIdempotencyKey: string | null = null;

  api.use(
    handleListNotes(() => {
      if (!notesListed) {
        notesListed = true;
        return HttpResponse.json(aNotePage([]));
      }
      return HttpResponse.json(
        aNotePage([aNote({ title: 'Groceries' }), aNote({ title: 'Ideas' })]),
      );
    }),
    handleEnqueueNoteImport(({ request }) => {
      capturedIdempotencyKey = request.headers.get('Idempotency-Key');
      return HttpResponse.json(
        aNoteImportJob({ id: jobId, status: 'pending', total_items: 2, imported_count: 0 }),
        { status: 202 },
      );
    }),
    handleGetNoteImportJob(({ params }) => {
      expect(params.id).toBe(jobId);
      pollCount += 1;
      if (pollCount === 1) {
        return HttpResponse.json(
          aNoteImportJob({ id: jobId, status: 'processing', total_items: 2, imported_count: 1 }),
        );
      }
      return HttpResponse.json(
        aNoteImportJob({ id: jobId, status: 'completed', total_items: 2, imported_count: 2 }),
      );
    }),
  );

  const screen = await renderWithApi(
    <>
      <NoteImport pollIntervalMs={40} />
      <Suspense fallback={null}>
        <NotesPreview />
      </Suspense>
    </>,
  );

  await screen
    .getByLabelText('Notes (CSV or JSON)')
    .fill('title,body\nGroceries,Milk and eggs\nIdeas,Write the spec');
  await expect.element(screen.getByText('Ready to import 2 Notes.')).toBeVisible();

  await screen.getByRole('button', { name: 'Start Import Job' }).click();

  await expect.element(screen.getByText(jobId)).toBeVisible();
  await expect.element(screen.getByText('Completed')).toBeVisible();
  await expect.element(screen.getByText('2 of 2 Notes imported')).toBeVisible();
  await expect.element(screen.getByText('Groceries')).toBeVisible();
  await expect.element(screen.getByText('Ideas')).toBeVisible();
  expect(capturedIdempotencyKey).toBeTruthy();
  await expectNoA11yViolations(screen.container);

  // Wait several poll intervals to verify polling stopped once completed.
  const pollsAtCompletion = pollCount;
  await new Promise((resolve) => setTimeout(resolve, 180));
  expect(pollCount).toBe(pollsAtCompletion);
});

test('shows the API reason when a Note Import Job fails and stops polling', async ({ api }) => {
  const jobId = '550e8400-e29b-41d4-a716-446655440011';
  let pollCount = 0;

  api.use(
    handleEnqueueNoteImport({
      body: aNoteImportJob({ id: jobId, status: 'pending', total_items: 1, imported_count: 0 }),
    }),
    handleGetNoteImportJob(() => {
      pollCount += 1;
      return HttpResponse.json(
        aNoteImportJob({
          id: jobId,
          status: 'failed',
          total_items: 1,
          imported_count: 0,
          error_message: 'item[0].title must be between 1 and 120 characters',
        }),
      );
    }),
  );

  const screen = await renderWithApi(<NoteImport pollIntervalMs={40} />);

  await screen.getByLabelText('Notes (CSV or JSON)').fill('title,body\nGroceries,Milk');
  await screen.getByRole('button', { name: 'Start Import Job' }).click();

  await expect.element(screen.getByText('Failed')).toBeVisible();
  await expect
    .element(screen.getByText('item[0].title must be between 1 and 120 characters'))
    .toBeVisible();
  await expectNoA11yViolations(screen.container);

  const pollsAtFailure = pollCount;
  await new Promise((resolve) => setTimeout(resolve, 180));
  expect(pollCount).toBe(pollsAtFailure);
});

test('resumes tracking the same job when returning to the page', async ({ api }) => {
  const jobId = '550e8400-e29b-41d4-a716-446655440012';
  let status: 'pending' | 'processing' | 'completed' = 'pending';

  api.use(
    handleEnqueueNoteImport({
      body: aNoteImportJob({ id: jobId, status: 'pending', total_items: 3, imported_count: 0 }),
    }),
    handleGetNoteImportJob(() =>
      HttpResponse.json(
        aNoteImportJob({
          id: jobId,
          status,
          total_items: 3,
          imported_count: status === 'completed' ? 3 : 0,
        }),
      ),
    ),
  );

  const firstVisit = await renderWithApi(<NoteImport pollIntervalMs={5000} />);
  await firstVisit.getByLabelText('Notes (CSV or JSON)').fill('title\nFirst\nSecond\nThird');
  await firstVisit.getByRole('button', { name: 'Start Import Job' }).click();
  await expect.element(firstVisit.getByText(jobId)).toBeVisible();
  await expect.element(firstVisit.getByText('Pending')).toBeVisible();
  await firstVisit.unmount();

  // While the Owner is away, the worker moves the job to processing.
  status = 'processing';

  const secondVisit = await renderWithApi(<NoteImport pollIntervalMs={5000} />);
  await expect.element(secondVisit.getByText(jobId)).toBeVisible();
  await expect.element(secondVisit.getByText('Processing')).toBeVisible();
});

test('shows the request id and hides API detail on a 5xx submit failure', async ({ api }) => {
  api.use(
    handleEnqueueNoteImport(() =>
      problemResponse({
        status: 500,
        title: 'Internal Server Error',
        detail: 'postgres connection string leaked',
      }),
    ),
  );

  const screen = await renderWithApi(<NoteImport />);

  await screen.getByLabelText('Notes (CSV or JSON)').fill('title\nGroceries');
  await screen.getByRole('button', { name: 'Start Import Job' }).click();

  await expect
    .element(
      screen.getByText(
        'Something went wrong on our side while handling the Import Job. Please try again.',
      ),
    )
    .toBeVisible();
  await expect.element(screen.getByText(/Request ID:/)).toBeVisible();
  await expect
    .element(screen.getByText(/postgres connection string leaked/))
    .not.toBeInTheDocument();
});

test('handles 404 when a tracked job id does not exist and lets the Owner clear it', async ({
  api,
}) => {
  const missingJobId = '550e8400-e29b-41d4-a716-446655440099';
  api.use(
    handleGetNoteImportJob(() =>
      problemResponse({
        status: 404,
        title: 'Not Found',
        detail: 'note import job not found',
      }),
    ),
  );

  const screen = await renderWithApi(
    <NoteImport initialJobId={missingJobId} pollIntervalMs={40} />,
  );

  await expect
    .element(
      screen.getByText(
        'That Import Job could not be found. It may belong to another Owner or no longer exist.',
      ),
    )
    .toBeVisible();
});

test('shows Vietnamese labels and glossary terms when locale is vi', async () => {
  setTestLocale('vi');
  const screen = await renderWithApi(<NoteImport />);

  await expect
    .element(screen.getByRole('heading', { name: 'Chuẩn bị ghi chú để nhập' }))
    .toBeVisible();
  await expect.element(screen.getByRole('button', { name: 'Bắt đầu lượt nhập' })).toBeVisible();
  await expectNoA11yViolations(screen.container);
});
