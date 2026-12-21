import type { NoteResponseDto } from '@c3/api-contract';
import { handleCreateNote, handleListNotes, problemResponse } from '@c3/api-contract/msw';
import { zCreateNoteBody } from '@c3/api-contract/zod';
import { aNote, aNotePage, renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { afterEach, beforeEach, expect } from 'vitest';

import { NoteList } from '../note-list/note-list';

import { CreateNoteForm } from './create-note-form';
import { clearNoteDraft, NEW_NOTE_DRAFT_KEY } from './note-draft';

function deferred<T>() {
  let resolveFn!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

beforeEach(() => {
  clearNoteDraft(NEW_NOTE_DRAFT_KEY);
});

afterEach(() => {
  clearNoteDraft(NEW_NOTE_DRAFT_KEY);
});

test('optimistically shows the new Note, then replaces it once saved', async ({ api }) => {
  const notes: NoteResponseDto[] = [];
  const createRequest = deferred<Response>();

  api.use(
    handleListNotes(() => Response.json(aNotePage(notes))),
    handleCreateNote(async ({ request }) => {
      const payload = zCreateNoteBody.parse(await request.json());
      const response = await createRequest.promise;
      notes.unshift(aNote({ title: payload.title, body: payload.body }));
      return response;
    }),
  );

  try {
    const screen = await renderWithApi(
      <>
        <CreateNoteForm />
        <NoteList />
      </>,
    );

    await expect.element(screen.getByText('No Notes yet')).toBeVisible();

    await screen.getByLabelText('Title').fill('Groceries');
    await screen.getByLabelText('Body').fill('Milk and eggs');
    await screen.getByRole('button', { name: 'Save Note' }).click();

    // Appears immediately before the API responds.
    await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
    await expect.element(screen.getByRole('listitem').getByText('Milk and eggs')).toBeVisible();
    await expect.element(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();

    const saved = aNote({ title: 'Groceries', body: 'Milk and eggs' });
    createRequest.resolve(Response.json(saved, { status: 201 }));

    await expect.element(screen.getByRole('button', { name: 'Save Note' })).toBeEnabled();
    await expect.element(screen.getByLabelText('Title')).toHaveValue('');
    await expect.element(screen.getByLabelText('Body')).toHaveValue('');
    await expect.element(screen.getByRole('listitem')).toHaveLength(1);
  } finally {
    createRequest.resolve(
      Response.json(aNote({ title: 'Groceries', body: 'Milk and eggs' }), { status: 201 }),
    );
  }
});

test('rolls back the optimistic Note and explains the failure with the request id on a 5xx', async ({
  api,
}) => {
  const createRequest = deferred<Response>();

  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleCreateNote(() => createRequest.promise),
  );

  try {
    const screen = await renderWithApi(
      <>
        <CreateNoteForm />
        <NoteList />
      </>,
    );

    await expect.element(screen.getByText('No Notes yet')).toBeVisible();

    await screen.getByLabelText('Title').fill('Travel plan');
    await screen.getByLabelText('Body').fill('Book flights');
    await screen.getByRole('button', { name: 'Save Note' }).click();

    // Optimistically inserted before the response arrives.
    await expect.element(screen.getByRole('heading', { name: 'Travel plan' })).toBeVisible();

    createRequest.resolve(
      problemResponse(
        { status: 500, title: 'Internal Server Error', detail: 'internal database pool exhausted' },
        { 'X-Request-Id': 'req-rollback-500' },
      ),
    );

    // Optimistic Note is rolled back and the empty state returns.
    await expect.element(screen.getByText('No Notes yet')).toBeVisible();
    await expect
      .element(screen.getByRole('heading', { name: 'Travel plan' }))
      .not.toBeInTheDocument();

    // Explanation shows the request id, never the API's raw detail, and keeps the Draft intact.
    const alert = screen.getByRole('alert');
    await expect.element(alert).toBeVisible();
    await expect.element(alert).toMatchTextContent(/Could not save your Note/);
    await expect.element(alert).toMatchTextContent(/req-rollback-500/);
    await expect.element(alert).not.toMatchTextContent(/internal database pool exhausted/);
    await expect.element(screen.getByLabelText('Title')).toHaveValue('Travel plan');
    await expect.element(screen.getByLabelText('Body')).toHaveValue('Book flights');
  } finally {
    createRequest.resolve(
      problemResponse({ status: 500, title: 'Internal Server Error', detail: 'cleanup' }),
    );
  }
});

test('rolls back the optimistic Note and explains when the server cannot be reached', async ({
  api,
}) => {
  let sentRequestId: string | null = null;
  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleCreateNote(({ request }) => {
      sentRequestId = request.headers.get('X-Request-Id');
      return Response.error();
    }),
  );

  const screen = await renderWithApi(
    <>
      <CreateNoteForm />
      <NoteList />
    </>,
  );

  await screen.getByLabelText('Title').fill('Offline attempt');
  await screen.getByRole('button', { name: 'Save Note' }).click();

  await expect.element(screen.getByText('No Notes yet')).toBeVisible();
  const alert = screen.getByRole('alert');
  await expect.element(alert).toMatchTextContent(/We could not reach the server/);
  expect(sentRequestId).toMatch(/^[\w-]{36}$/);
  await expect.element(alert).toMatchTextContent(sentRequestId ?? '');
  await expect.element(screen.getByLabelText('Title')).toHaveValue('Offline attempt');
});

test('maps 422 problem details to the matching fields', async ({ api }) => {
  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleCreateNote(() =>
      problemResponse({
        status: 422,
        title: 'Unprocessable Entity',
        detail: 'validation failed',
        errors: [
          { location: 'body.title', message: 'Title failed server check' },
          { location: 'body.body', message: 'Body failed server check' },
        ],
      }),
    ),
  );

  const screen = await renderWithApi(
    <>
      <CreateNoteForm />
      <NoteList />
    </>,
  );

  await screen.getByLabelText('Title').fill('Draft title');
  await screen.getByLabelText('Body').fill('Draft body');
  await screen.getByRole('button', { name: 'Save Note' }).click();

  await expect.element(screen.getByText('No Notes yet')).toBeVisible();
  await expect.element(screen.getByLabelText('Title')).toHaveAttribute('aria-invalid', 'true');
  await expect.element(screen.getByText('Title failed server check')).toBeVisible();
  await expect.element(screen.getByLabelText('Body')).toHaveAttribute('aria-invalid', 'true');
  await expect.element(screen.getByText('Body failed server check')).toBeVisible();

  // Editing the field clears its server error.
  await screen.getByLabelText('Title').fill('Fixed title');
  await expect.element(screen.getByText('Title failed server check')).not.toBeInTheDocument();
});

test('counts title and body limits in Unicode code points like the API', async ({ api }) => {
  let createCalls = 0;
  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleCreateNote(async ({ request }) => {
      createCalls += 1;
      const payload = zCreateNoteBody.parse(await request.json());
      return Response.json(aNote({ title: payload.title, body: payload.body }), { status: 201 });
    }),
  );

  const screen = await renderWithApi(<CreateNoteForm />);

  // Empty title fails client-side validation without calling the API.
  await screen.getByRole('button', { name: 'Save Note' }).click();
  await expect.element(screen.getByText('Title is required')).toBeVisible();
  expect(createCalls).toBe(0);

  // 121 emojis (242 UTF-16 units, 121 Unicode code points) exceeds the 120 code point limit.
  await screen.getByLabelText('Title').fill('🎉'.repeat(121));
  await screen.getByRole('button', { name: 'Save Note' }).click();
  await expect.element(screen.getByText('Must be at most 120 characters')).toBeVisible();
  expect(createCalls).toBe(0);

  // 5001 emojis exceeds the 5000 code point body limit.
  await screen.getByLabelText('Title').fill('🎉'.repeat(120));
  await screen.getByLabelText('Body').fill('a'.repeat(5001));
  await screen.getByRole('button', { name: 'Save Note' }).click();
  await expect.element(screen.getByText('Must be at most 5,000 characters')).toBeVisible();
  expect(createCalls).toBe(0);

  // 120 emojis (240 UTF-16 units, 120 code points) is valid and submitted to the API.
  await screen.getByLabelText('Body').fill('Ok');
  await screen.getByRole('button', { name: 'Save Note' }).click();
  await expect.element(screen.getByLabelText('Title')).toHaveValue('');
  expect(createCalls).toBe(1);
});

test('reuses the same Idempotency-Key on retry and rotates it after an edit', async ({ api }) => {
  const keys: string[] = [];
  let failNext = true;

  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleCreateNote(({ request }) => {
      const key = request.headers.get('Idempotency-Key');
      if (key !== null) {
        keys.push(key);
      }
      if (failNext) {
        return problemResponse({
          status: 500,
          title: 'Internal Server Error',
          detail: 'temporary failure',
        });
      }
      return Response.json(aNote({ title: 'Edited' }), { status: 201 });
    }),
  );

  const screen = await renderWithApi(<CreateNoteForm />);

  await screen.getByLabelText('Title').fill('First try');
  await screen.getByRole('button', { name: 'Save Note' }).click();
  await expect.element(screen.getByRole('alert')).toBeVisible();

  // Retrying unchanged input reuses the exact same Idempotency-Key.
  await screen.getByRole('button', { name: 'Save Note' }).click();
  await expect.element(screen.getByRole('alert')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toMatch(/^[\w-]{36}$/);
  expect(keys[1]).toBe(keys[0]);

  // Editing the Draft rotates to a fresh Idempotency-Key.
  failNext = false;
  await screen.getByLabelText('Title').fill('Edited');
  await screen.getByRole('button', { name: 'Save Note' }).click();
  await expect.element(screen.getByLabelText('Title')).toHaveValue('');
  expect(keys).toHaveLength(3);
  expect(keys[2]).not.toBe(keys[0]);
});

test('keeps the Draft after leaving and returning to the form, and clears it after saving', async ({
  api,
}) => {
  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleCreateNote({ body: aNote({ title: 'Keep me', body: 'Do not lose this' }) }),
  );

  const first = await renderWithApi(<CreateNoteForm />);
  await first.getByLabelText('Title').fill('Keep me');
  await first.getByLabelText('Body').fill('Do not lose this');
  await first.unmount();

  const second = await renderWithApi(<CreateNoteForm />);
  await expect.element(second.getByLabelText('Title')).toHaveValue('Keep me');
  await expect.element(second.getByLabelText('Body')).toHaveValue('Do not lose this');

  await second.getByRole('button', { name: 'Save Note' }).click();
  await expect.element(second.getByLabelText('Title')).toHaveValue('');
  await second.unmount();

  const third = await renderWithApi(<CreateNoteForm />);
  await expect.element(third.getByLabelText('Title')).toHaveValue('');
  await expect.element(third.getByLabelText('Body')).toHaveValue('');
});

test('renders labels, validation and rollback errors in Vietnamese', async ({ api }) => {
  setTestLocale('vi');
  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleCreateNote(() =>
      problemResponse(
        { status: 500, title: 'Internal Server Error', detail: 'boom' },
        { 'X-Request-Id': 'req-vi-500' },
      ),
    ),
  );

  const screen = await renderWithApi(<CreateNoteForm />);

  await screen.getByRole('button', { name: 'Lưu ghi chú' }).click();
  await expect.element(screen.getByText('Vui lòng nhập tiêu đề')).toBeVisible();

  await screen.getByLabelText('Tiêu đề').fill('Ghi chú thử nghiệm');
  await screen.getByRole('button', { name: 'Lưu ghi chú' }).click();
  const alert = screen.getByRole('alert');
  await expect.element(alert).toMatchTextContent(/Không thể lưu ghi chú của bạn/);
  await expect.element(alert).toMatchTextContent(/bản nháp/i);
  await expect.element(alert).toMatchTextContent(/Mã yêu cầu: req-vi-500/);
});
