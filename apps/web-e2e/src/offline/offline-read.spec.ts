import type { Page } from '@playwright/test';
import { z } from 'zod';

import { expect, seedNotes, test } from '../harness';

const webManifestSchema = z.object({
  name: z.string(),
  short_name: z.string(),
  start_url: z.string(),
  display: z.string(),
  icons: z.array(
    z.object({
      src: z.string(),
      sizes: z.string(),
      type: z.string(),
    }),
  ),
});

const QUERY_CACHE_DB = 'c3-query-cache';
const QUERY_CACHE_STORE = 'cache';
const QUERY_CACHE_KEY = 'tanstack-query';

async function waitForServiceWorkerControl(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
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
    return registration.active?.scriptURL ?? '';
  });
}

async function readPersistedQueryCount(page: Page): Promise<number | null> {
  return page.evaluate(
    async ({ dbName, storeName, key }) => {
      return new Promise<number | null>((resolve) => {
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
            resolve(Array.isArray(queries) ? queries.length : null);
          });
          getRequest.addEventListener('error', () => {
            database.close();
            resolve(null);
          });
        });
      });
    },
    { dbName: QUERY_CACHE_DB, storeName: QUERY_CACHE_STORE, key: QUERY_CACHE_KEY },
  );
}

test('the app serves a valid installable web manifest and registers the service worker', async ({
  page,
}) => {
  await page.goto('/notes');

  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    'href',
    '/manifest.webmanifest',
  );
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f59e0b');

  const manifestResponse = await page.request.get('/manifest.webmanifest');
  expect(manifestResponse.status()).toBe(200);
  expect(manifestResponse.headers()['x-content-type-options']).toBe('nosniff');

  const manifest = webManifestSchema.parse(await manifestResponse.json());
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/notes');
  expect(manifest.icons.some((icon) => icon.sizes === '192x192' && icon.type === 'image/png')).toBe(
    true,
  );
  expect(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.type === 'image/png')).toBe(
    true,
  );

  for (const icon of manifest.icons) {
    const iconResponse = await page.request.get(icon.src);
    expect(iconResponse.status(), icon.src).toBe(200);
    expect(iconResponse.headers()['x-content-type-options'], icon.src).toBe('nosniff');
  }

  const swResponse = await page.request.get('/sw.js');
  expect(swResponse.status()).toBe(200);
  expect(swResponse.headers()['cache-control']).toBe('no-cache');
  expect(swResponse.headers()['x-content-type-options']).toBe('nosniff');

  const activeScriptUrl = await waitForServiceWorkerControl(page);
  expect(activeScriptUrl).toMatch(/\/sw\.js$/u);
});

test('service worker caches static assets only and never API data', async ({
  page,
  owner,
  stack,
}) => {
  const [created] = await seedNotes(owner, [
    { title: 'Secret plane note', body: 'Stored in IndexedDB, never in Cache Storage' },
  ]);
  if (created === undefined) {
    throw new Error('failed to seed note');
  }

  await page.goto('/notes');
  await waitForServiceWorkerControl(page);
  await page.getByRole('link', { name: /Secret plane note/u }).click();
  await expect(page.getByRole('heading', { name: 'Secret plane note' })).toBeVisible();

  const cached = await page.evaluate(async () => {
    const names = await caches.keys();
    const urls: string[] = [];
    for (const name of names) {
      const cache = await caches.open(name);
      const requests = await cache.keys();
      for (const request of requests) {
        urls.push(request.url);
      }
    }
    return { names, urls };
  });

  expect(cached.names.some((name) => name.startsWith('c3-static-'))).toBe(true);
  expect(cached.urls.some((url) => url.endsWith('/offline-shell.html'))).toBe(true);
  expect(cached.urls.some((url) => url.endsWith('/manifest.webmanifest'))).toBe(true);
  expect(cached.urls.some((url) => /\/assets\/[\w.-]+\.js$/u.test(url))).toBe(true);
  expect(cached.urls.some((url) => /\/assets\/[\w.-]+\.css$/u.test(url))).toBe(true);

  for (const url of cached.urls) {
    const parsed = new URL(url);
    expect(url.startsWith(stack.apiUrl), `API URL must never be cached: ${url}`).toBe(false);
    expect(parsed.origin, `cross-origin URL must never be cached: ${url}`).toBe(stack.webUrl);
    expect(parsed.pathname.startsWith('/api'), `API path must never be cached: ${url}`).toBe(false);
    expect(parsed.pathname.startsWith('/_serverFn'), `serverFn must never be cached: ${url}`).toBe(
      false,
    );
    expect(parsed.pathname.startsWith('/notes'), `SSR Note HTML must never be cached: ${url}`).toBe(
      false,
    );
    expect(parsed.pathname, `root redirect must never be cached: ${url}`).not.toBe('/');
  }
});

test('an Owner can read previously seen Notes while offline', async ({ page, context, owner }) => {
  const [planeNote, packingNote] = await seedNotes(owner, [
    { title: 'Plane reading', body: 'Chapter 1: IndexedDB keeps Notes readable offline' },
    { title: 'Packing list', body: 'Passport, adapter and headphones' },
  ]);
  if (planeNote === undefined || packingNote === undefined) {
    throw new Error('failed to seed notes');
  }

  await page.goto('/notes');
  await waitForServiceWorkerControl(page);

  await expect(page.getByRole('heading', { name: 'Plane reading' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Packing list' })).toBeVisible();

  // Open one Note online so its detail query is persisted too, then return to the list.
  await page.getByRole('link', { name: /Plane reading/u }).click();
  await expect(page.getByRole('heading', { name: 'Plane reading' })).toBeVisible();
  await expect(page.getByText('Chapter 1: IndexedDB keeps Notes readable offline')).toBeVisible();
  await page.getByRole('link', { name: 'Back to Notes' }).click();
  await expect(page.getByRole('heading', { name: 'Packing list' })).toBeVisible();

  // Wait for the debounced IndexedDB persistence to complete before cutting the network.
  await expect.poll(() => readPersistedQueryCount(page)).toBeGreaterThanOrEqual(2);

  try {
    await context.setOffline(true);
    await expect(page.getByRole('status')).toContainText('Offline — showing saved Notes.');

    // Reloading while offline boots from the static offline shell and restores Notes from IndexedDB.
    await page.reload();
    await expect(page.getByRole('status')).toContainText('Offline — showing saved Notes.');
    await expect(page.getByRole('heading', { name: 'Plane reading' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Packing list' })).toBeVisible();

    // Opening the previously visited Note renders from the restored IndexedDB query cache.
    await page.getByRole('link', { name: /Plane reading/u }).click();
    await expect(page).toHaveURL(`/notes/${planeNote.id}`);
    await expect(page.getByRole('heading', { name: 'Plane reading' })).toBeVisible();
    await expect(page.getByText('Chapter 1: IndexedDB keeps Notes readable offline')).toBeVisible();
    await expect(page.getByText('Version 1')).toBeVisible();

    // Opening a Note only seen in the list also works offline by falling back to the cached list.
    await page.getByRole('link', { name: 'Back to Notes' }).click();
    await page.getByRole('link', { name: /Packing list/u }).click();
    await expect(page).toHaveURL(`/notes/${packingNote.id}`);
    await expect(page.getByRole('heading', { name: 'Packing list' })).toBeVisible();
    await expect(page.getByText('Passport, adapter and headphones')).toBeVisible();
  } finally {
    await context.setOffline(false);
  }

  await expect(page.getByText('Offline — showing saved Notes.')).toHaveCount(0);
});

test('signing out clears the persisted offline query cache', async ({ page, owner }) => {
  await seedNotes(owner, [{ title: 'Private note', body: 'Must be removed on sign-out' }]);

  await page.goto('/notes');
  await expect(page.getByRole('heading', { name: 'Private note' })).toBeVisible();
  await expect.poll(() => readPersistedQueryCount(page)).toBeGreaterThanOrEqual(1);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in/u);
  await expect.poll(() => readPersistedQueryCount(page)).toBeNull();
});
