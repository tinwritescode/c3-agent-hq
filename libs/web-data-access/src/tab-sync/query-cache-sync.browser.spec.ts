import {
  getNoteOptions,
  listNotesInfiniteOptions,
  listNotesOptions,
} from '@c3/api-contract/react-query';
import { afterEach, expect, test } from 'vitest';

import { aNote, aNotePage, createTestClients } from '../testing';

import { createBroadcastChannel } from './broadcast-channel';
import { attachQueryCacheTabSync } from './query-cache-sync';

const cleanups: Array<() => void> = [];

function uniqueChannelName(): string {
  return `c3-test-query-sync-${crypto.randomUUID()}`;
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

test('syncs query updates and infinite queries across tabs without overwriting fresher data', async () => {
  const channelName = uniqueChannelName();
  const tabA = createTestClients();
  const tabB = createTestClients();

  const syncA = attachQueryCacheTabSync({ queryClient: tabA.queryClient, channelName });
  const syncB = attachQueryCacheTabSync({ queryClient: tabB.queryClient, channelName });
  cleanups.push(syncA.dispose, syncB.dispose);

  const listOptionsA = listNotesInfiniteOptions({ client: tabA.api });
  const listOptionsB = listNotesInfiniteOptions({ client: tabB.api });

  const created = aNote({ title: 'Synced Note', body: 'Written in tab A' });
  const now = Date.now();
  tabA.queryClient.setQueryData(
    listOptionsA.queryKey,
    {
      pages: [aNotePage([created])],
      pageParams: [undefined],
    },
    { updatedAt: now },
  );

  await expect
    .poll(() => tabB.queryClient.getQueryData(listOptionsB.queryKey)?.pages[0]?.items[0]?.title)
    .toBe('Synced Note');

  // An older update from tab A must not overwrite fresher local data in tab B.
  const detailOptionsA = getNoteOptions({ client: tabA.api, path: { id: created.id } });
  const detailOptionsB = getNoteOptions({ client: tabB.api, path: { id: created.id } });
  tabB.queryClient.setQueryData(
    detailOptionsB.queryKey,
    aNote({ ...created, title: 'Fresher B' }),
    {
      updatedAt: now + 5_000,
    },
  );
  await expect
    .poll(() => tabA.queryClient.getQueryData(detailOptionsA.queryKey)?.title)
    .toBe('Fresher B');

  tabA.queryClient.setQueryData(detailOptionsA.queryKey, aNote({ ...created, title: 'Stale A' }), {
    updatedAt: now,
  });

  // Give BroadcastChannel time to deliver, then confirm tab B kept its fresher title.
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(tabB.queryClient.getQueryData(detailOptionsB.queryKey)?.title).toBe('Fresher B');
});

test('propagates invalidations and removals across tabs without broadcast echo loops', async () => {
  const channelName = uniqueChannelName();
  const tabA = createTestClients();
  const tabB = createTestClients();
  const observerChannel = createBroadcastChannel(channelName);
  const seenMessages: unknown[] = [];
  const stopObserving = observerChannel.subscribe((message) => {
    seenMessages.push(message);
  });

  const syncA = attachQueryCacheTabSync({ queryClient: tabA.queryClient, channelName });
  const syncB = attachQueryCacheTabSync({ queryClient: tabB.queryClient, channelName });
  cleanups.push(syncA.dispose, syncB.dispose, stopObserving, () => {
    observerChannel.close();
  });

  const optionsA = listNotesOptions({ client: tabA.api });
  const optionsB = listNotesOptions({ client: tabB.api });

  tabA.queryClient.setQueryData(optionsA.queryKey, aNotePage([aNote({ title: 'First' })]));
  await expect
    .poll(() => tabB.queryClient.getQueryData(optionsB.queryKey)?.items[0]?.title)
    .toBe('First');

  // Wait briefly to confirm Tab B did not echo the update back onto the channel.
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(seenMessages).toHaveLength(1);

  // Invalidation propagates once without looping.
  await tabA.queryClient.invalidateQueries({ queryKey: optionsA.queryKey });
  await expect
    .poll(() => tabB.queryClient.getQueryState(optionsB.queryKey)?.isInvalidated)
    .toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(seenMessages).toHaveLength(2);

  // Removal propagates to inactive queries in the other tab without looping.
  tabA.queryClient.removeQueries({ queryKey: optionsA.queryKey });
  await expect.poll(() => tabB.queryClient.getQueryData(optionsB.queryKey)).toBeUndefined();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(seenMessages).toHaveLength(3);
});

test('ignores malformed messages on the query cache broadcast channel', async () => {
  const channelName = uniqueChannelName();
  const tabA = createTestClients();
  const rawSender = createBroadcastChannel(channelName);

  const syncA = attachQueryCacheTabSync({ queryClient: tabA.queryClient, channelName });
  cleanups.push(syncA.dispose, () => {
    rawSender.close();
  });

  const optionsA = listNotesOptions({ client: tabA.api });
  tabA.queryClient.setQueryData(optionsA.queryKey, aNotePage([aNote({ title: 'Untouched' })]));

  rawSender.publish(null);
  rawSender.publish({ type: 'unknown', senderId: 'other' });
  rawSender.publish({ type: 'query-updated', senderId: 'other', queryHash: 123 });

  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(tabA.queryClient.getQueryData(optionsA.queryKey)?.items[0]?.title).toBe('Untouched');
});
