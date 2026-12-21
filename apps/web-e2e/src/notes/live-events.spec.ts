import type { Page } from '@playwright/test';

import { expect, pageProblems, seedNotes, test } from '../harness';

// Valid 1x1 transparent PNG for live Attachment E2E.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** Waits until the page's SSE Note Events connection is open and receiving events. */
async function openNotesWithLiveEvents(page: Page, path: string, apiUrl: string): Promise<void> {
  const connected = page.waitForResponse(
    (response) => response.url() === `${apiUrl}/api/v1/notes/events` && response.status() === 200,
  );
  await page.goto(path);
  await connected;
}

test('an Owner sees Notes created, updated and deleted on another device live without reloading', async ({
  page: laptop,
  openDevice,
  stack,
}) => {
  const laptopProblems = pageProblems(laptop);
  const phone = await openDevice();
  const phoneProblems = pageProblems(phone);

  // Laptop stays on /notes with live SSE connected while Phone creates a Note.
  await openNotesWithLiveEvents(laptop, '/notes', stack.apiUrl);
  await expect(laptop.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();

  await phone.goto('/notes');
  await phone.getByLabel('Title').fill('Live grocery list');
  await phone.getByLabel('Body').fill('Coffee beans and oat milk');
  await phone.getByRole('button', { name: 'Save Note' }).click();

  // Laptop sees the new Note live without reloading.
  await expect(laptop.getByRole('heading', { name: 'Live grocery list' })).toBeVisible();
  await expect(laptop.getByText('Coffee beans and oat milk')).toBeVisible();

  // Both devices open the Note; Phone edits it -> Laptop sees Version 2 live without reloading.
  await laptop.getByRole('link', { name: /Live grocery list/ }).click();
  await expect(laptop.getByText('Version 1')).toBeVisible();

  await phone.getByRole('link', { name: /Live grocery list/ }).click();
  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByLabel('Title').fill('Live grocery list (v2)');
  await phone.getByLabel('Body').fill('Coffee beans, oat milk and sourdough');
  await phone.getByRole('button', { name: 'Save changes' }).click();
  await expect(phone.getByText('Version 2')).toBeVisible();

  await expect(laptop.getByRole('heading', { name: 'Live grocery list (v2)' })).toBeVisible();
  await expect(laptop.getByText('Version 2')).toBeVisible();
  await expect(laptop.getByText('Coffee beans, oat milk and sourdough')).toBeVisible();

  // Laptop returns to /notes and sees the updated title; Phone deletes the Note -> disappears live on Laptop.
  await laptop.getByRole('link', { name: 'Back to Notes' }).click();
  await expect(laptop).toHaveURL('/notes');
  await expect(laptop.getByRole('heading', { name: 'Live grocery list (v2)' })).toBeVisible();

  await phone.getByRole('button', { name: 'Delete' }).click();
  await phone.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();
  await expect(phone).toHaveURL('/notes');

  await expect(laptop.getByRole('heading', { name: 'Live grocery list (v2)' })).toHaveCount(0);
  await expect(laptop.getByRole('listitem')).toHaveCount(0);

  expect(laptopProblems).toEqual([]);
  expect(phoneProblems).toEqual([]);
});

test('a device viewing a Note sees a notice live when another device deletes it', async ({
  page: laptop,
  openDevice,
  owner,
  stack,
}) => {
  const laptopProblems = pageProblems(laptop);
  const [created] = await seedNotes(owner, [{ title: 'Temporary note', body: 'Will be deleted' }]);
  if (!created) {
    throw new Error('failed to seed note');
  }
  const phone = await openDevice();
  const phoneProblems = pageProblems(phone);

  await openNotesWithLiveEvents(laptop, `/notes/${created.id}`, stack.apiUrl);
  await expect(laptop.getByRole('heading', { name: 'Temporary note' })).toBeVisible();

  await phone.goto(`/notes/${created.id}`);
  await phone.getByRole('button', { name: 'Delete' }).click();
  await phone.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();
  await expect(phone).toHaveURL('/notes');

  await expect(laptop.getByRole('alert')).toContainText('This Note was deleted on another device.');
  await expect(laptop.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(laptop.getByRole('button', { name: 'Delete' })).toHaveCount(0);

  expect(laptopProblems).toEqual([]);
  expect(phoneProblems).toEqual([]);
});

test('after a dropped SSE connection reconnects, cached queries are invalidated to catch up', async ({
  page: laptop,
  context,
  owner,
  stack,
}) => {
  const [initial] = await seedNotes(owner, [{ title: 'Before disconnect', body: 'Initial' }]);
  if (!initial) {
    throw new Error('failed to seed note');
  }

  let sseRequests = 0;
  laptop.on('request', (request) => {
    if (request.url() === `${stack.apiUrl}/api/v1/notes/events`) {
      sseRequests += 1;
    }
  });

  await openNotesWithLiveEvents(laptop, '/notes', stack.apiUrl);
  await expect(laptop.getByRole('heading', { name: 'Before disconnect' })).toBeVisible();
  const connectionsBeforeDrop = sseRequests;

  // Drop connectivity on Laptop while another device creates a Note directly against the API.
  await context.setOffline(true);
  await expect(laptop.getByRole('status')).toContainText('Offline — showing saved Notes.');

  await seedNotes(owner, [
    { title: 'Created while laptop was offline', body: 'Caught up via refetch' },
  ]);

  // Restore connectivity: SSE reconnects and invalidates cached queries (no server replay store).
  await context.setOffline(false);
  await expect.poll(() => sseRequests).toBeGreaterThan(connectionsBeforeDrop);
  await expect(
    laptop.getByRole('heading', { name: 'Created while laptop was offline' }),
  ).toBeVisible();
});

test('live Note Events are isolated per Owner across browser contexts', async ({
  page: ownerAPage,
  openDevice,
  owner,
  otherOwner,
  stack,
}) => {
  const ownerAProblems = pageProblems(ownerAPage);
  const ownerBPage = await openDevice({ owner: otherOwner });
  const ownerBProblems = pageProblems(ownerBPage);

  await Promise.all([
    openNotesWithLiveEvents(ownerAPage, '/notes', stack.apiUrl),
    openNotesWithLiveEvents(ownerBPage, '/notes', stack.apiUrl),
  ]);

  await seedNotes(otherOwner, [{ title: 'Owner B secret live note' }]);
  await expect(ownerBPage.getByRole('heading', { name: 'Owner B secret live note' })).toBeVisible();

  await seedNotes(owner, [{ title: 'Owner A own live note' }]);
  await expect(ownerAPage.getByRole('heading', { name: 'Owner A own live note' })).toBeVisible();
  await expect(ownerAPage.getByText('Owner B secret live note')).toHaveCount(0);
  await expect(ownerBPage.getByText('Owner A own live note')).toHaveCount(0);

  expect(ownerAProblems).toEqual([]);
  expect(ownerBProblems).toEqual([]);
});

test('an Owner sees Attachments added and removed on another device live without reloading or changing Note Version', async ({
  page: laptop,
  openDevice,
  owner,
  stack,
}) => {
  const laptopProblems = pageProblems(laptop);
  const [note] = await seedNotes(owner, [{ title: 'Shared spec', body: 'Initial spec body' }]);
  if (!note) {
    throw new Error('failed to seed note');
  }

  const phone = await openDevice();
  const phoneProblems = pageProblems(phone);

  // Laptop opens the Note detail page with live SSE connected while Phone uploads an Attachment.
  await openNotesWithLiveEvents(laptop, `/notes/${note.id}`, stack.apiUrl);
  await expect(laptop.getByRole('heading', { name: 'Shared spec' })).toBeVisible();
  await expect(laptop.getByText('Version 1')).toBeVisible();
  await expect(laptop.getByText('No Attachments yet.')).toBeVisible();

  await phone.goto(`/notes/${note.id}`);
  await phone.getByLabel('Attach files').setInputFiles({
    name: 'live-shot.png',
    mimeType: 'image/png',
    buffer: TINY_PNG,
  });
  await expect(phone.getByText('live-shot.png', { exact: true })).toBeVisible();

  // Laptop receives attachment.added live, updates count to 1 of 10, keeps Version 1, and can view it.
  await expect(laptop.getByText('live-shot.png', { exact: true })).toBeVisible();
  await expect(laptop.getByText('1 of 10')).toBeVisible();
  await expect(laptop.getByText('Version 1')).toBeVisible();

  const laptopItem = laptop.getByRole('listitem').filter({ hasText: 'live-shot.png' });
  await laptopItem.getByRole('button', { name: 'View' }).click();
  await expect(laptopItem.getByRole('img', { name: 'live-shot.png' })).toBeVisible();

  // Phone removes the Attachment -> Laptop sees it disappear live with its preview closed and Version 1 intact.
  await phone.getByRole('button', { name: 'Remove live-shot.png' }).click();
  await phone.getByRole('alertdialog').getByRole('button', { name: 'Remove Attachment' }).click();
  await expect(phone.getByText('No Attachments yet.')).toBeVisible();

  await expect(laptop.getByText('live-shot.png', { exact: true })).toHaveCount(0);
  await expect(laptop.getByText('No Attachments yet.')).toBeVisible();
  await expect(laptop.getByText('0 of 10')).toBeVisible();
  await expect(laptop.getByText('Version 1')).toBeVisible();

  expect(laptopProblems).toEqual([]);
  expect(phoneProblems).toEqual([]);
});

test('an Owner sees Notes from a finished Note Import Job appear live on another device without reloading', async ({
  page: laptop,
  openDevice,
  otherOwner,
  stack,
}) => {
  const laptopProblems = pageProblems(laptop);
  const phone = await openDevice();
  const phoneProblems = pageProblems(phone);
  const otherOwnerPage = await openDevice({ owner: otherOwner });
  const otherOwnerProblems = pageProblems(otherOwnerPage);

  // Laptop (same Owner) and another Owner both sit on /notes with live SSE connected.
  await Promise.all([
    openNotesWithLiveEvents(laptop, '/notes', stack.apiUrl),
    openNotesWithLiveEvents(otherOwnerPage, '/notes', stack.apiUrl),
  ]);
  await expect(laptop.getByText('No Notes yet')).toBeVisible();

  // Phone runs a real background Note Import Job processed by go-engine + PostgreSQL NOTIFY.
  await phone.goto('/notes/import');
  await phone
    .getByLabel('Notes (CSV or JSON)')
    .fill(
      ['title,body', 'Imported Live 1,From Go worker', 'Imported Live 2,Second imported note'].join(
        '\n',
      ),
    );
  await phone.getByRole('button', { name: 'Start Import Job' }).click();
  await expect(phone.getByText('Completed')).toBeVisible();

  // Laptop sees the imported Notes appear live without reloading; other Owner sees nothing.
  await expect(laptop.getByRole('heading', { name: 'Imported Live 1' })).toBeVisible();
  await expect(laptop.getByRole('heading', { name: 'Imported Live 2' })).toBeVisible();
  await expect(otherOwnerPage.getByText('Imported Live 1')).toHaveCount(0);
  await expect(otherOwnerPage.getByText('Imported Live 2')).toHaveCount(0);

  expect(laptopProblems).toEqual([]);
  expect(phoneProblems).toEqual([]);
  expect(otherOwnerProblems).toEqual([]);
});
