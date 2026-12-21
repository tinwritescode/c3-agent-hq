---
title: Web tab synchronization
description: Cross-tab auth state propagation and TanStack Query cache synchronization over BroadcastChannel.
---

Same-origin tabs stay in sync through two dedicated `BroadcastChannel` bridges: `apps/web/src/auth/auth-tab-sync.ts` for authentication transitions and `@c3/web-data-access/tab-sync` for TanStack Query cache changes.

## broadcast-auth-transitions

Propagate sign-in, sign-out, and `401` session expiry across tabs with `createAuthTabSync` (`apps/web/src/auth/auth-tab-sync.ts`) without placing tokens, cookies, or Owner identifiers in the broadcast payload. On remote sign-out, cancel in-flight queries, redirect protected tabs to `/sign-in`, and clear `QueryClient` so cached Notes and IndexedDB are wiped immediately.

**Reason:** Leaving another open tab signed in after sign-out or session expiry leaks cached private Notes on screen and in IndexedDB, while broadcasting credentials over `BroadcastChannel` exposes secrets unnecessarily when the browser already shares session cookies across same-origin tabs.

**Enforcer:** `test:apps/web/src/auth/auth-tab-sync.spec.tsx#signing out in one tab clears the cache and sends another tab to sign in`, `test:apps/web/src/auth/auth-tab-sync.spec.tsx#a 401 session expiry in one tab signs out other tabs without broadcasting credentials`, `test:apps/web-e2e/src/tab-sync/tab-sync.spec.ts#signing out in one tab signs out another open tab and clears cached Notes`, `test:apps/web-e2e/src/tab-sync/tab-sync.spec.ts#signing in on one tab updates another signed-out tab to its destination`

**Bad**

```ts
const channel = new BroadcastChannel('auth');
// Broadcasts a bearer token and leaves other tabs' query caches intact.
channel.postMessage({ type: 'signed-in', token });
```

**Good**

```ts
const authSync = createAuthTabSync();
authSync.attach({ router, queryClient, auth });
// Broadcasts only `{ type: 'signed-in' | 'signed-out', senderId }`; each tab checks its real session.
authSync.notifySignedOut();
```

## broadcast-query-cache

Synchronize TanStack Query cache updates, invalidations, and removals across tabs with `attachQueryCacheTabSync` from `@c3/web-data-access/tab-sync`. Validate every incoming `BroadcastChannel` payload with Zod, suppress re-broadcasting while applying remote messages, and never overwrite strictly fresher local data (`dataUpdatedAt`).

**Reason:** Unvalidated messages break `typescript/no-any`, missing echo-loop suppression creates an infinite cross-tab broadcast storm, and blind overwrites replace fresher local edits with delayed snapshots from another tab.

**Enforcer:** `test:libs/web-data-access/src/tab-sync/query-cache-sync.browser.spec.ts#syncs query updates and infinite queries across tabs without overwriting fresher data`, `test:libs/web-data-access/src/tab-sync/query-cache-sync.browser.spec.ts#propagates invalidations and removals across tabs without broadcast echo loops`, `test:apps/web-e2e/src/tab-sync/tab-sync.spec.ts#creating a Note in one tab shows it in another open tab without reloading`

**Bad**

```ts
const channel = new BroadcastChannel('queries');
queryClient.getQueryCache().subscribe((event) => {
  channel.postMessage({ key: event.query.queryKey, data: event.query.state.data });
});
channel.onmessage = (event) => {
  // Loops forever and overwrites newer data with older snapshots.
  queryClient.setQueryData(event.data.key, event.data.data);
};
```

**Good**

```ts
attachQueryCacheTabSync({ queryClient });
```
