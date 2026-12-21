import type { Page } from '@playwright/test';

import { expect, pageProblems, seedNotes, test } from '../harness';

const QUERY_CACHE_DB = 'c3-query-cache';
const QUERY_CACHE_STORE = 'cache';
const QUERY_CACHE_KEY = 'tanstack-query';

async function waitForServiceWorkerControl(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller === null) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => {
            resolve();
          },
          { once: true },
        );
      });
    }
  });
}

async function readPersistedCounts(
  page: Page,
): Promise<{ readonly queries: number; readonly mutations: number } | null> {
  return page.evaluate(
    async ({ dbName, storeName, key }) => {
      return new Promise<{ readonly queries: number; readonly mutations: number } | null>(
        (resolve) => {
          const openRequest = indexedDB.open(dbName, 1);
          openRequest.addEventListener('upgradeneeded', () => {
            const database = openRequest.result;
            if (!database.objectStoreNames.contains(storeName)) {
              database.createObjectStore(storeName);
            }
          });
          openRequest.addEventListener('error', () => {
            resolve(null);
          });
          openRequest.addEventListener('success', () => {
            const database = openRequest.result;
            if (!database.objectStoreNames.contains(storeName)) {
              database.close();
              resolve(null);
              return;
            }
            const transaction = database.transaction(storeName, 'readonly');
            const getRequest = transaction.objectStore(storeName).get(key);
            getRequest.addEventListener('success', () => {
              const raw: unknown = getRequest.result;
              database.close();
              if (typeof raw !== 'object' || raw === null) {
                resolve(null);
                return;
              }
              const state: unknown = Reflect.get(raw, 'state');
              if (typeof state !== 'object' || state === null) {
                resolve(null);
                return;
              }
              const queries: unknown = Reflect.get(state, 'queries');
              const mutations: unknown = Reflect.get(state, 'mutations');
              if (!Array.isArray(queries) || !Array.isArray(mutations)) {
                resolve(null);
                return;
              }
              resolve({ queries: queries.length, mutations: mutations.length });
            });
            getRequest.addEventListener('error', () => {
              database.close();
              resolve(null);
            });
          });
        },
      );
    },
    { dbName: QUERY_CACHE_DB, storeName: QUERY_CACHE_STORE, key: QUERY_CACHE_KEY },
  );
}

test('an Owner creates an Unsynced Note offline, edits it before sync, and stays on its page as the URL updates in place on reconnect', async ({
  page,
  context,
  stack,
}) => {
  const problems = pageProblems(page);
  const createdRequests: { readonly key: string | undefined; readonly body: string | null }[] = [];
  let patchCount = 0;

  page.on('request', (request) => {
    if (request.url() === `${stack.apiUrl}/api/v1/notes` && request.method() === 'POST') {
      createdRequests.push({
        key: request.headers()['idempotency-key'],
        body: request.postData(),
      });
    }
    if (request.url().startsWith(`${stack.apiUrl}/api/v1/notes/`) && request.method() === 'PATCH') {
      patchCount += 1;
    }
  });

  await page.goto('/notes');
  await waitForServiceWorkerControl(page);
  await expect(page.getByText('No Notes yet')).toBeVisible();
  await expect.poll(async () => (await readPersistedCounts(page))?.queries ?? 0).toBeGreaterThan(0);

  try {
    await context.setOffline(true);
    await expect(page.getByRole('status')).toContainText('Offline — showing saved Notes.');

    // Create a Note offline -> appears immediately with a visible Unsynced Note label.
    await page.getByLabel('Title').fill('Train journal');
    await page.getByLabel('Body').fill('Departed on time');
    await page.getByRole('button', { name: 'Save Note' }).click();

    await expect(page.getByLabel('Title')).toHaveValue('');
    await expect(page.getByRole('heading', { name: 'Train journal' })).toBeVisible();
    await expect(page.getByText('Unsynced Note')).toBeVisible();

    // Open the Unsynced Note -> URL carries a temporary id.
    await page.getByRole('link', { name: /Train journal/u }).click();
    await expect(page).toHaveURL(/\/notes\/temp-[\da-f-]+$/u);
    await expect(page.getByRole('heading', { level: 1, name: 'Train journal' })).toBeVisible();
    await expect(page.getByText('Unsynced Note')).toBeVisible();

    // Edit the Unsynced Note before sync -> merges into the pending create.
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Title').fill('Train journal (edited offline)');
    await page.getByLabel('Body').fill('Departed on time and arrived early');
    await page.getByRole('button', { name: 'Save changes' }).click();

    await expect(
      page.getByRole('heading', { level: 1, name: 'Train journal (edited offline)' }),
    ).toBeVisible();
    await expect(page.getByText('Departed on time and arrived early')).toBeVisible();
    await expect(page.getByText('Unsynced Note')).toBeVisible();
    expect(createdRequests).toHaveLength(0);
    expect(patchCount).toBe(0);
  } finally {
    await context.setOffline(false);
  }

  // On reconnect, ONE POST runs (no PATCH) and the URL updates in place to the real API UUID.
  await expect(page).toHaveURL(
    /\/notes\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u,
  );
  await expect(page.getByText('Unsynced Note')).toHaveCount(0);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Train journal (edited offline)' }),
  ).toBeVisible();
  await expect(page.getByText('Departed on time and arrived early')).toBeVisible();
  await expect(page.getByText('Version 1')).toBeVisible();

  expect(createdRequests).toHaveLength(1);
  expect(createdRequests[0]?.key).toMatch(/^[\w-]{36}$/u);
  expect(createdRequests[0]?.body).toContain('Train journal (edited offline)');
  expect(patchCount).toBe(0);

  // Confirm the Note persisted in PostgreSQL across a reload.
  await page.reload();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Train journal (edited offline)' }),
  ).toBeVisible();
  expect(problems).toEqual([]);
});

test('offline creates, edits and deletes pause across reload and resume in order reusing their Idempotency-Key', async ({
  page,
  context,
  owner,
  stack,
}) => {
  const problems = pageProblems(page);
  const [noteToEdit, noteToDelete] = await seedNotes(owner, [
    { title: 'Packing checklist', body: 'Passport' },
    { title: 'Old reminder', body: 'Remove this offline' },
  ]);
  if (noteToEdit === undefined || noteToDelete === undefined) {
    throw new Error('failed to seed notes');
  }

  const replayedRequests: {
    readonly method: string;
    readonly url: string;
    readonly idempotencyKey?: string;
    readonly ifMatch?: string;
  }[] = [];

  page.on('request', (request) => {
    if (
      request.url().startsWith(`${stack.apiUrl}/api/v1/notes`) &&
      ['POST', 'PATCH', 'DELETE'].includes(request.method())
    ) {
      const idempotencyKey = request.headers()['idempotency-key'];
      const ifMatch = request.headers()['if-match'];
      replayedRequests.push({
        method: request.method(),
        url: request.url(),
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        ...(ifMatch === undefined ? {} : { ifMatch }),
      });
    }
  });

  await page.goto('/notes');
  await waitForServiceWorkerControl(page);
  await expect(page.getByRole('heading', { name: 'Packing checklist' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Old reminder' })).toBeVisible();
  await expect.poll(async () => (await readPersistedCounts(page))?.queries ?? 0).toBeGreaterThan(0);

  let persistedKey: string | undefined;

  try {
    await context.setOffline(true);
    await expect(page.getByRole('status')).toContainText('Offline — showing saved Notes.');

    // 1. Create a new Unsynced Note offline.
    await page.getByLabel('Title').fill('Queued creation');
    await page.getByLabel('Body').fill('First in queue');
    await page.getByRole('button', { name: 'Save Note' }).click();
    await expect(page.getByRole('heading', { name: 'Queued creation' })).toBeVisible();

    // 2. Edit an existing Note offline.
    await page.getByRole('link', { name: /Packing checklist/u }).click();
    await expect(page).toHaveURL(`/notes/${noteToEdit.id}`);
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Title').fill('Packing checklist (updated offline)');
    await page.getByLabel('Body').fill('Passport and charger');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Pending sync')).toBeVisible();

    // 3. Delete another existing Note offline.
    await page.getByRole('link', { name: 'Back to Notes' }).click();
    await page.getByRole('link', { name: /Old reminder/u }).click();
    await expect(page).toHaveURL(`/notes/${noteToDelete.id}`);
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();
    await expect(page).toHaveURL('/notes');

    // Wait for all 3 paused mutations to persist in IndexedDB and capture the queued Idempotency-Key.
    await expect.poll(async () => (await readPersistedCounts(page))?.mutations ?? 0).toBe(3);

    persistedKey = await page.evaluate(
      async ({ dbName, storeName, key }) => {
        return new Promise<string | undefined>((resolve) => {
          const req = indexedDB.open(dbName, 1);
          req.addEventListener('success', () => {
            const db = req.result;
            const tx = db.transaction(storeName, 'readonly');
            const get = tx.objectStore(storeName).get(key);
            get.addEventListener('success', () => {
              const raw: unknown = get.result;
              db.close();
              const state: unknown =
                typeof raw === 'object' && raw !== null ? Reflect.get(raw, 'state') : null;
              const mutations: unknown =
                typeof state === 'object' && state !== null
                  ? Reflect.get(state, 'mutations')
                  : null;
              if (!Array.isArray(mutations)) {
                resolve(undefined);
                return;
              }
              const first: unknown = mutations[0];
              const mState: unknown =
                typeof first === 'object' && first !== null ? Reflect.get(first, 'state') : null;
              const vars: unknown =
                typeof mState === 'object' && mState !== null
                  ? Reflect.get(mState, 'variables')
                  : null;
              const idem: unknown =
                typeof vars === 'object' && vars !== null
                  ? Reflect.get(vars, 'idempotencyKey')
                  : undefined;
              resolve(typeof idem === 'string' ? idem : undefined);
            });
          });
        });
      },
      { dbName: QUERY_CACHE_DB, storeName: QUERY_CACHE_STORE, key: QUERY_CACHE_KEY },
    );
    expect(persistedKey).toMatch(/^[\w-]{36}$/u);

    // Reload while STILL offline: all 3 queued changes survive via IndexedDB and offline shell.
    await page.reload();
    await expect(page.getByRole('status')).toContainText('Offline — showing saved Notes.');
    await expect(page.getByRole('heading', { name: 'Queued creation' })).toBeVisible();
    await expect(page.getByText('Unsynced Note')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Packing checklist (updated offline)' }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Old reminder' })).toHaveCount(0);
    expect(replayedRequests).toEqual([]);
  } finally {
    await context.setOffline(false);
  }

  // Reconnect: paused mutations replay strictly in FIFO order, reusing the persisted Idempotency-Key.
  await expect.poll(() => replayedRequests.length).toBe(3);
  expect(replayedRequests.map((entry) => entry.method)).toEqual(['POST', 'PATCH', 'DELETE']);
  expect(replayedRequests[0]?.idempotencyKey).toBe(persistedKey);
  expect(replayedRequests[1]?.url).toBe(`${stack.apiUrl}/api/v1/notes/${noteToEdit.id}`);
  expect(replayedRequests[1]?.ifMatch).toBe('"1"');
  expect(replayedRequests[2]?.url).toBe(`${stack.apiUrl}/api/v1/notes/${noteToDelete.id}`);

  await expect(page.getByText('Unsynced Note')).toHaveCount(0);
  await expect(page.getByText('Pending sync')).toHaveCount(0);

  // Confirm final state persisted in PostgreSQL across an online reload.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Queued creation' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Packing checklist (updated offline)' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Old reminder' })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('an offline edit replays with its starting Note Version and opens the Edit Conflict dialog on reconnect', async ({
  page: laptop,
  context: laptopContext,
  openDevice,
  owner,
  stack,
}) => {
  const laptopProblems = pageProblems(laptop);
  const [created] = await seedNotes(owner, [{ title: 'Trip plan', body: 'Book train' }]);
  if (created === undefined) {
    throw new Error('failed to seed note');
  }

  const phone = await openDevice();
  const phoneProblems = pageProblems(phone);

  const laptopPatchIfMatches: string[] = [];
  laptop.on('request', (request) => {
    if (
      request.method() === 'PATCH' &&
      request.url() === `${stack.apiUrl}/api/v1/notes/${created.id}`
    ) {
      const header = request.headers()['if-match'];
      if (header !== undefined) {
        laptopPatchIfMatches.push(header);
      }
    }
  });

  await laptop.goto(`/notes/${created.id}`);
  await phone.goto(`/notes/${created.id}`);
  await expect(laptop.getByText('Version 1')).toBeVisible();
  await expect(phone.getByText('Version 1')).toBeVisible();

  try {
    // Laptop goes offline and edits Version 1.
    await laptopContext.setOffline(true);
    await laptop.getByRole('button', { name: 'Edit' }).click();
    await laptop.getByLabel('Title').fill('Trip plan (laptop offline)');
    await laptop.getByLabel('Body').fill('Book train and museum');
    await laptop.getByRole('button', { name: 'Save changes' }).click();
    await expect(laptop.getByText('Pending sync')).toBeVisible();

    // Phone edits online -> server advances to Version 2.
    await phone.getByRole('button', { name: 'Edit' }).click();
    await phone.getByLabel('Title').fill('Trip plan (phone online)');
    await phone.getByLabel('Body').fill('Book train and hotel');
    await phone.getByRole('button', { name: 'Save changes' }).click();
    await expect(phone.getByText('Version 2')).toBeVisible();
  } finally {
    // Laptop reconnects -> replays PATCH with If-Match: "1" -> 412 opens Edit Conflict dialog.
    await laptopContext.setOffline(false);
  }

  const conflictDialog = laptop.getByRole('alertdialog');
  await expect(conflictDialog).toBeVisible();
  await expect(conflictDialog.getByRole('heading', { name: 'Edit Conflict' })).toBeVisible();
  expect(laptopPatchIfMatches).toEqual(['"1"']);

  // Owner chooses Load newest Version: editor shows Version 2, offline Draft stays alongside.
  await conflictDialog.getByRole('button', { name: 'Load newest Version' }).click();
  await expect(conflictDialog).toBeHidden();
  await expect(laptop.getByLabel('Title')).toHaveValue('Trip plan (phone online)');
  await expect(laptop.getByLabel('Body')).toHaveValue('Book train and hotel');
  await expect(laptop.getByRole('heading', { name: 'Your Draft (from Version 1)' })).toBeVisible();
  await expect(laptop.getByText('Trip plan (laptop offline)')).toBeVisible();
  await expect(laptop.getByText('Book train and museum')).toBeVisible();

  // Owner combines and saves against Version 2 -> Version 3.
  await laptop.getByLabel('Title').fill('Trip plan (resolved)');
  await laptop.getByLabel('Body').fill('Book train, hotel and museum');
  await laptop.getByRole('button', { name: 'Save changes' }).click();

  await expect(laptop.getByRole('heading', { name: 'Trip plan (resolved)' })).toBeVisible();
  await expect(laptop.getByText('Version 3')).toBeVisible();
  expect(laptopPatchIfMatches).toEqual(['"1"', '"2"']);

  expect(laptopProblems.filter((problem) => !problem.includes('412'))).toEqual([]);
  expect(phoneProblems).toEqual([]);
});

test('an offline delete treats 404 as success when the Note was already deleted on another device', async ({
  page: laptop,
  context: laptopContext,
  openDevice,
  owner,
  stack,
}) => {
  const laptopProblems = pageProblems(laptop);
  const [created] = await seedNotes(owner, [
    { title: 'Delete on two devices', body: 'Already removed elsewhere' },
  ]);
  if (created === undefined) {
    throw new Error('failed to seed note');
  }

  const phone = await openDevice();
  const phoneProblems = pageProblems(phone);

  let deleteStatus: number | undefined;
  laptop.on('response', (response) => {
    if (
      response.request().method() === 'DELETE' &&
      response.url() === `${stack.apiUrl}/api/v1/notes/${created.id}`
    ) {
      deleteStatus = response.status();
    }
  });

  await laptop.goto('/notes');
  await waitForServiceWorkerControl(laptop);
  await laptop.getByRole('link', { name: /Delete on two devices/u }).click();
  await expect(laptop).toHaveURL(`/notes/${created.id}`);
  await expect(laptop.getByRole('heading', { name: 'Delete on two devices' })).toBeVisible();
  await phone.goto(`/notes/${created.id}`);
  await expect(phone.getByRole('heading', { name: 'Delete on two devices' })).toBeVisible();

  try {
    // Laptop deletes the Note while offline.
    await laptopContext.setOffline(true);
    await laptop.getByRole('button', { name: 'Delete' }).click();
    await laptop.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();
    await expect(laptop).toHaveURL('/notes');
    await expect(laptop.getByText('No Notes yet')).toBeVisible();

    // Phone deletes the exact same Note online first.
    await phone.getByRole('button', { name: 'Delete' }).click();
    await phone.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();
    await expect(phone).toHaveURL('/notes');
  } finally {
    // Laptop reconnects -> DELETE returns 404 and is treated cleanly as success.
    await laptopContext.setOffline(false);
  }

  await expect.poll(() => deleteStatus).toBe(404);
  await expect(laptop.getByText('No Notes yet')).toBeVisible();
  await expect(laptop.getByRole('alert')).toHaveCount(0);

  await laptop.reload();
  await expect(laptop.getByText('No Notes yet')).toBeVisible();
  expect(laptopProblems.filter((problem) => !problem.includes('404'))).toEqual([]);
  expect(phoneProblems).toEqual([]);
});
