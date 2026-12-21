import { enqueueNoteImport, exportNotesCsv, getNoteImportJob, listNotes } from '@c3/api-contract';

import { expect, seedNotes, test } from '../harness';

test('the Go engine streams a Note Export', async ({ owner }) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);

  const { data, response } = await exportNotesCsv({ client: owner.api, parseAs: 'text' });

  expect(response?.headers.get('X-Export-Engine')).toBe('go');
  expect(data).toContain('Groceries');
});

test('the Go engine runs a Note Import Job', async ({ owner }) => {
  const { data: job } = await enqueueNoteImport({
    client: owner.api,
    body: { items: [{ title: 'Imported' }] },
    throwOnError: true,
  });

  await expect
    .poll(async () => {
      const { data } = await getNoteImportJob({ client: owner.api, path: { id: job.id } });
      return data?.status;
    })
    .toBe('completed');
  const { data: page } = await listNotes({ client: owner.api, throwOnError: true });
  expect(page.items.map(({ title }) => title)).toEqual(['Imported']);
});

test('storage has a private bucket that only the web app may use from a browser', async ({
  stack,
}) => {
  if (stack.storageUrl === undefined) {
    throw new Error('the compose stack publishes no storage');
  }
  const object = `${stack.storageUrl}/c3-attachments/some-object`;
  const preflight = (origin: string) =>
    fetch(object, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type',
      },
    });

  // A bucket that is missing answers 404, and a public one 404 for the object.
  expect((await fetch(object)).status).toBe(403);
  const fromTheApp = await preflight(new URL(stack.webUrl).origin);
  expect(fromTheApp.headers.get('Access-Control-Allow-Origin')).toBe(stack.webUrl);
  const fromElsewhere = await preflight('http://elsewhere.example');
  expect(fromElsewhere.headers.get('Access-Control-Allow-Origin')).toBeNull();
});
