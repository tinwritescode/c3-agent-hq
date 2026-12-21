import { handleListNotes } from '@c3/api-contract/msw';
import { aNote, aNotePage, renderWithApi, test } from '@c3/web-data-access/testing';
import { expectNoA11yViolations } from '@c3/web-util/a11y';
import { HttpResponse } from 'msw';
import { expect } from 'vitest';

import { NoteList, NoteListPending } from './note-list';

test("shows the Owner's Notes newest first by default", async ({ api }) => {
  api.use(
    handleListNotes({
      body: aNotePage([
        aNote({
          title: 'Older note',
          body: 'First written',
          created_at: '2026-01-01T09:00:00.000Z',
        }),
        aNote({
          title: 'Newer note',
          body: 'Written later',
          created_at: '2026-01-02T09:00:00.000Z',
        }),
      ]),
    }),
  );

  const screen = await renderWithApi(<NoteList />);

  const items = screen.getByRole('listitem');
  await expect.element(items).toHaveLength(2);
  await expect.element(items.first()).toMatchTextContent(/Newer note/);
  await expect.element(items.last()).toMatchTextContent(/Older note/);
  await expect.element(screen.getByText('You have reached the end of your Notes.')).toBeVisible();
  await expectNoA11yViolations(screen.container);
});

test('says so when the Owner has no Notes', async ({ api }) => {
  api.use(handleListNotes({ body: aNotePage([]) }));

  const screen = await renderWithApi(<NoteList />);

  await expect.element(screen.getByText('No Notes yet')).toBeVisible();
  await expect.element(screen.getByRole('list')).not.toBeInTheDocument();
  await expectNoA11yViolations(screen.container);
});

test('renders the loading state', async () => {
  const screen = await renderWithApi(<NoteListPending />);

  await expect.element(screen.getByRole('status', { name: 'Loading Notes…' })).toBeVisible();
});

test('loads more pages via the Link header, shows loading state, then end-of-list', async ({
  api,
}) => {
  let releaseSecondPage: (() => void) | undefined;
  const secondPageReady = new Promise<void>((resolve) => {
    releaseSecondPage = resolve;
  });

  api.use(
    handleListNotes(async ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      if (cursor === null) {
        return HttpResponse.json(
          aNotePage([aNote({ title: 'First page note', created_at: '2026-01-01T09:00:00.000Z' })], {
            has_more: true,
          }),
          {
            headers: {
              Link: '</api/v1/notes?limit=20&cursor=page-2-token>; rel="next"',
            },
          },
        );
      }
      if (cursor === 'page-2-token') {
        await secondPageReady;
        return HttpResponse.json(
          aNotePage(
            [aNote({ title: 'Second page note', created_at: '2026-01-02T09:00:00.000Z' })],
            { has_more: false },
          ),
        );
      }
      return new HttpResponse(null, { status: 400 });
    }),
  );

  const screen = await renderWithApi(<NoteList />);

  await expect.element(screen.getByRole('heading', { name: 'First page note' })).toBeVisible();
  // The sentinel is visible immediately in the short test list, triggering page 2.
  await expect.element(screen.getByRole('status')).toMatchTextContent(/Loading more Notes/);

  releaseSecondPage?.();

  await expect.element(screen.getByRole('heading', { name: 'Second page note' })).toBeVisible();
  await expect.element(screen.getByText('You have reached the end of your Notes.')).toBeVisible();
});

test('filters and sorts Notes, and clears an empty search', async ({ api }) => {
  api.use(
    handleListNotes({
      body: aNotePage([
        aNote({ title: 'Zebra', body: 'Milk', created_at: '2026-01-01T09:00:00.000Z' }),
        aNote({ title: 'Alpha', body: 'Eggs', created_at: '2026-01-02T09:00:00.000Z' }),
      ]),
    }),
  );

  const screen = await renderWithApi(<NoteList />);

  await screen.getByLabelText('Sort Notes').selectOptions('oldest');
  await expect.element(screen.getByRole('listitem').first()).toMatchTextContent(/Zebra/);

  await screen.getByLabelText('Sort Notes').selectOptions('title');
  await expect.element(screen.getByRole('listitem').first()).toMatchTextContent(/Alpha/);

  await screen.getByLabelText('Search Notes').fill('nothing-matches');
  await expect.element(screen.getByText('No matching Notes')).toBeVisible();

  await screen.getByRole('button', { name: 'Clear search' }).click();
  await expect.element(screen.getByRole('listitem')).toHaveLength(2);
});
