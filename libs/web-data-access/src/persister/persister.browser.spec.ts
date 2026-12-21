import { listNotesInfiniteOptions, listNotesOptions } from '@c3/api-contract/react-query';
import { afterEach, expect, test } from 'vitest';

import { aNote, aNotePage, createTestClients } from '../testing';

import { attachQueryCachePersistence, createIndexedDbPersister } from './persister';

const databasesToClean: string[] = [];

function uniqueDbName(): string {
  const name = `c3-test-query-cache-${crypto.randomUUID()}`;
  databasesToClean.push(name);
  return name;
}

afterEach(async () => {
  while (databasesToClean.length > 0) {
    const dbName = databasesToClean.pop();
    if (dbName !== undefined) {
      await new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(dbName);
        request.addEventListener('success', () => {
          resolve();
        });
        request.addEventListener('error', () => {
          resolve();
        });
        request.addEventListener('blocked', () => {
          resolve();
        });
      });
    }
  }
});

test('persists queries to IndexedDB, restores on load, and clears storage when the cache is cleared', async () => {
  const dbName = uniqueDbName();
  const persister = createIndexedDbPersister({ dbName });
  const { api, queryClient } = createTestClients();

  const firstSession = attachQueryCachePersistence({
    queryClient,
    persister,
    throttleMs: 10,
  });
  await firstSession.restored;

  const listOptions = listNotesInfiniteOptions({ client: api });
  const page = aNotePage([aNote({ title: 'Saved for flight', body: 'Read on the plane' })]);
  queryClient.setQueryData(listOptions.queryKey, {
    pages: [page],
    pageParams: [undefined],
  });
  await firstSession.persistNow();
  firstSession.dispose();

  // A fresh tab creates a brand-new QueryClient and restores the persisted cache from IndexedDB.
  const { api: secondApi, queryClient: secondClient } = createTestClients();
  const secondSession = attachQueryCachePersistence({
    queryClient: secondClient,
    persister: createIndexedDbPersister({ dbName }),
    throttleMs: 10,
  });
  const wasRestored = await secondSession.restored;
  expect(wasRestored).toBe(true);

  const restoredData = secondClient.getQueryData(
    listNotesInfiniteOptions({ client: secondApi }).queryKey,
  );
  expect(restoredData?.pages[0]?.items[0]?.title).toBe('Saved for flight');
  expect(restoredData?.pages[0]?.items[0]?.body).toBe('Read on the plane');

  // Clearing the QueryClient (as on sign-out or 401) wipes IndexedDB so the next session is empty.
  secondClient.clear();
  await expect.poll(() => persister.restore()).toBeUndefined();
  secondSession.dispose();
});

test('does not overwrite fresher SSR data when restoring an older IndexedDB cache', async () => {
  const dbName = uniqueDbName();
  const persister = createIndexedDbPersister({ dbName });
  const { api, queryClient } = createTestClients();
  const options = listNotesOptions({ client: api });

  const oldTimestamp = Date.now() - 60_000;
  const freshTimestamp = Date.now();

  const firstSession = attachQueryCachePersistence({ queryClient, persister, throttleMs: 10 });
  await firstSession.restored;
  queryClient.setQueryData(options.queryKey, aNotePage([aNote({ title: 'Older cached note' })]), {
    updatedAt: oldTimestamp,
  });
  await firstSession.persistNow();
  firstSession.dispose();

  // Next visit starts with fresher SSR data already hydrated in memory before IndexedDB resolves.
  const { api: ssrApi, queryClient: ssrClient } = createTestClients();
  const ssrOptions = listNotesOptions({ client: ssrApi });
  ssrClient.setQueryData(ssrOptions.queryKey, aNotePage([aNote({ title: 'Fresher SSR note' })]), {
    updatedAt: freshTimestamp,
  });

  const secondSession = attachQueryCachePersistence({
    queryClient: ssrClient,
    persister: createIndexedDbPersister({ dbName }),
    throttleMs: 10,
  });
  await secondSession.restored;

  expect(ssrClient.getQueryData(ssrOptions.queryKey)?.items[0]?.title).toBe('Fresher SSR note');
  secondSession.dispose();
});

test('discards expired or buster-mismatched persisted caches', async () => {
  const dbName = uniqueDbName();
  const persister = createIndexedDbPersister({ dbName });
  const { api, queryClient } = createTestClients();
  const options = listNotesOptions({ client: api });

  const session = attachQueryCachePersistence({
    queryClient,
    persister,
    buster: 'v1',
    throttleMs: 10,
  });
  await session.restored;
  queryClient.setQueryData(options.queryKey, aNotePage([aNote({ title: 'Stale cache' })]));
  await session.persistNow();
  session.dispose();

  const { api: nextApi, queryClient: nextClient } = createTestClients();
  const nextSession = attachQueryCachePersistence({
    queryClient: nextClient,
    persister: createIndexedDbPersister({ dbName }),
    buster: 'v2',
    throttleMs: 10,
  });
  const wasRestored = await nextSession.restored;
  expect(wasRestored).toBe(false);
  expect(nextClient.getQueryData(listNotesOptions({ client: nextApi }).queryKey)).toBeUndefined();
  expect(await persister.restore()).toBeUndefined();
  nextSession.dispose();
});
