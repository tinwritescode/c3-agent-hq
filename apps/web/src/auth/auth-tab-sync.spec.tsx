import { handleListNotes } from '@c3/api-contract/msw';
import { createBroadcastChannel } from '@c3/web-data-access/tab-sync';
import { aNote, aNotePage, test } from '@c3/web-data-access/testing';
import { HttpResponse } from 'msw';
import { afterEach, expect } from 'vitest';
import { page } from 'vitest/browser';
import { z } from 'zod';

import { createTestAuthSession, renderApp } from '../testing/render-app';

const groceries = aNotePage([aNote({ title: 'Groceries' })]);
const cleanups: Array<() => void> = [];

function uniqueChannelName(): string {
  return `c3-test-auth-sync-${crypto.randomUUID()}`;
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

test('signing out in one tab clears the cache and sends another tab to sign in', async ({
  api,
}) => {
  let listRequestsAfterSignOut = 0;
  let signedOut = false;
  api.use(
    handleListNotes(() => {
      if (signedOut) {
        listRequestsAfterSignOut += 1;
        return HttpResponse.json(
          { title: 'Unauthorized', status: 401, detail: 'signed out' },
          { status: 401, headers: { 'content-type': 'application/problem+json' } },
        );
      }
      return HttpResponse.json(groceries);
    }),
  );
  const baseAuth = createTestAuthSession({ signedIn: true });
  const auth = {
    ...baseAuth,
    signOut: async () => {
      signedOut = true;
      await baseAuth.signOut();
    },
  };
  const authSyncChannelName = uniqueChannelName();
  const querySyncChannelName = uniqueChannelName();

  const screen1 = await renderApp('/notes', {
    auth,
    authSyncChannelName,
    querySyncChannelName,
    onDispose: (dispose) => {
      cleanups.push(dispose);
    },
  });
  const screen2 = await renderApp('/notes', {
    auth,
    authSyncChannelName,
    querySyncChannelName,
    onDispose: (dispose) => {
      cleanups.push(dispose);
    },
  });
  const tab1 = page.elementLocator(screen1.container);
  const tab2 = page.elementLocator(screen2.container);

  await expect.element(tab1.getByRole('heading', { name: 'Groceries' })).toBeVisible();
  await expect.element(tab2.getByRole('heading', { name: 'Groceries' })).toBeVisible();

  await tab1.getByRole('button', { name: 'Sign out' }).click();

  await expect.element(tab1.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();
  await expect.element(tab2.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();
  await expect.element(tab2.getByRole('heading', { name: 'Groceries' })).not.toBeInTheDocument();
  expect(listRequestsAfterSignOut).toBe(0);
});

test('signing in on one tab updates another tab on sign-in with its return path', async ({
  api,
}) => {
  const auth = createTestAuthSession({ signedIn: false });
  const authSyncChannelName = uniqueChannelName();

  const screen1 = await renderApp('/sign-in', {
    auth,
    authSyncChannelName,
    onDispose: (dispose) => {
      cleanups.push(dispose);
    },
  });
  const screen2 = await renderApp('/notes?q=Groceries', {
    auth,
    authSyncChannelName,
    onDispose: (dispose) => {
      cleanups.push(dispose);
    },
  });
  const tab1 = page.elementLocator(screen1.container);
  const tab2 = page.elementLocator(screen2.container);

  await expect.element(tab1.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();
  await expect.element(tab2.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();

  api.use(handleListNotes({ body: groceries }));
  await tab1.getByRole('button', { name: 'Sign in' }).click();

  await expect.element(tab1.getByRole('heading', { name: 'Groceries' })).toBeVisible();
  await expect.element(tab2.getByRole('heading', { name: 'Groceries' })).toBeVisible();
  await expect.element(tab2.getByRole('searchbox')).toHaveValue('Groceries');
});

test('a 401 session expiry in one tab signs out other tabs without broadcasting credentials', async ({
  api,
}) => {
  const auth = createTestAuthSession({ signedIn: true });
  const authSyncChannelName = uniqueChannelName();
  const observer = createBroadcastChannel(authSyncChannelName);
  const broadcastPayloads: unknown[] = [];
  const stopObserving = observer.subscribe((message) => {
    broadcastPayloads.push(message);
  });
  cleanups.push(stopObserving, () => {
    observer.close();
  });

  api.use(handleListNotes({ body: groceries }));
  const screen2 = await renderApp('/notes', {
    auth,
    authSyncChannelName,
    onDispose: (dispose) => {
      cleanups.push(dispose);
    },
  });
  const tab2 = page.elementLocator(screen2.container);
  await expect.element(tab2.getByRole('heading', { name: 'Groceries' })).toBeVisible();

  // Tab 1 hits a 401 Unauthorized from the API.
  api.use(
    handleListNotes(() =>
      HttpResponse.json(
        { title: 'Unauthorized', status: 401, detail: 'token expired' },
        { status: 401, headers: { 'content-type': 'application/problem+json' } },
      ),
    ),
  );
  const screen1 = await renderApp('/notes', {
    auth,
    authSyncChannelName,
    onDispose: (dispose) => {
      cleanups.push(dispose);
    },
  });
  const tab1 = page.elementLocator(screen1.container);

  await expect.element(tab1.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();
  await expect.element(tab2.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();

  expect(broadcastPayloads.length).toBeGreaterThanOrEqual(1);
  const recordSchema = z.record(z.string(), z.unknown());
  for (const payload of broadcastPayloads) {
    const record = recordSchema.parse(payload);
    expect(Object.keys(record).toSorted()).toEqual(['senderId', 'type']);
    expect(record['type']).toBe('signed-out');
    expect(typeof record['senderId']).toBe('string');
  }
});

test('ignores malformed messages on the auth broadcast channel', async ({ api }) => {
  api.use(handleListNotes({ body: groceries }));
  const auth = createTestAuthSession({ signedIn: true });
  const authSyncChannelName = uniqueChannelName();
  const rawSender = createBroadcastChannel(authSyncChannelName);
  cleanups.push(() => {
    rawSender.close();
  });

  const screen = await renderApp('/notes', {
    auth,
    authSyncChannelName,
    onDispose: (dispose) => {
      cleanups.push(dispose);
    },
  });
  const tab = page.elementLocator(screen.container);
  await expect.element(tab.getByRole('heading', { name: 'Groceries' })).toBeVisible();

  rawSender.publish(null);
  rawSender.publish({ type: 'other', senderId: 'remote' });
  rawSender.publish({ type: 'signed-out' });

  await new Promise((resolve) => setTimeout(resolve, 30));
  await expect.element(tab.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});
