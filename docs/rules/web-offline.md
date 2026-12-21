---
title: Web offline and installability
description: IndexedDB query cache persistence, static-assets-only service worker, and installable web manifest.
---

Offline reading splits responsibilities cleanly: TanStack Query persists API data in IndexedDB (`@c3/web-data-access/persister`), while the service worker (`apps/web/src/offline/`) caches only built static assets and a data-free offline app shell.

## service-worker-static-only

Cache only same-origin static assets (`/assets/*`, `/icons/*`, `/favicon.svg`, `/manifest.webmanifest`, and the data-free `/offline-shell.html`) in the service worker. Never cache API responses, server functions (`/_serverFn`), cross-origin requests, or SSR HTML containing Owner data.

**Reason:** Caching API data or SSR HTML in the service worker duplicates the query cache, serves stale or another Owner's Notes after sign-out, and replays expired CSP nonces.

**Enforcer:** `test:apps/web/src/offline/sw-policy.spec.ts#allows only same-origin static assets and rejects API, server functions, SSR pages, and cross-origin URLs`, `test:apps/web-e2e/src/offline/offline-read.spec.ts#service worker caches static assets only and never API data`

**Bad**

```js
self.addEventListener('fetch', (event) => {
  if (event.request.url.includes('/api/v1/notes')) {
    event.respondWith(caches.match(event.request).then((c) => c || fetch(event.request)));
  }
});
```

**Good**

```ts
if (!isCacheableStaticAsset(url, self.location.origin)) {
  return;
}
```

## persist-cache-in-indexeddb

Persist TanStack Query's cache to IndexedDB with `attachQueryCachePersistence` from `@c3/web-data-access/persister`, restoring on load without overwriting fresher SSR data and wiping the persisted store immediately whenever `queryClient.clear()` runs on sign-out or `401`.

**Reason:** Keeping offline Notes inside TanStack Query's persisted IndexedDB cache preserves one source of truth for freshness, invalidation, and sign-out cleanup on shared devices.

**Enforcer:** `test:libs/web-data-access/src/persister/persister.browser.spec.ts#persists queries to IndexedDB, restores on load, and clears storage when the cache is cleared`, `test:apps/web-e2e/src/offline/offline-read.spec.ts#an Owner can read previously seen Notes while offline`

**Bad**

```ts
const notes = await listNotes({ client });
localStorage.setItem('notes', JSON.stringify(notes));
```

**Good**

```ts
attachQueryCachePersistence({
  queryClient,
  persister: createIndexedDbPersister(),
});
```

## installable-manifest

Link `/manifest.webmanifest` from `apps/web/src/routes/__root.tsx` with `name`, `short_name`, `start_url`, `display: "standalone"`, `theme_color`, and raster `192x192` and `512x512` PNG icons (including a maskable icon).

**Reason:** Browsers require a valid linked web app manifest with 192px and 512px PNG icons and a registered service worker before offering home-screen installation.

**Enforcer:** `test:apps/web/src/offline/manifest.spec.ts#web manifest is valid and references existing installable icons`, `test:apps/web-e2e/src/offline/offline-read.spec.ts#the app serves a valid installable web manifest and registers the service worker`

**Bad**

```json
{
  "name": "C3 Notes",
  "icons": [{ "src": "/favicon.svg", "sizes": "any", "type": "image/svg+xml" }]
}
```

**Good**

```json
{
  "name": "C3 Notes",
  "short_name": "C3 Notes",
  "start_url": "/notes",
  "display": "standalone",
  "theme_color": "#f59e0b",
  "icons": [
    { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    {
      "src": "/icons/icon-maskable-512.png",
      "sizes": "512x512",
      "type": "image/png",
      "purpose": "maskable"
    }
  ]
}
```

## offline-mutations-in-order

Pause Note creates, edits and deletes while offline in TanStack Query's persisted `MutationCache` under one shared `scope` (`OFFLINE_NOTE_MUTATION_SCOPE`) so they replay strictly in FIFO order on reconnect, reusing the original `Idempotency-Key` on creates and treating `404 Not Found` on offline deletes as success.

**Reason:** Replaying mutations out of order or rotating `Idempotency-Key` across reconnects creates duplicate Notes or breaks dependent changes; failing an offline delete on `404` surfaces a false error for a Note already removed on another device.

**Enforcer:** `test:libs/web-data-access/src/offline-mutations/offline-mutations.browser.spec.ts#pauses offline mutations in IndexedDB and resumes them in FIFO order reusing their Idempotency-Key`, `test:libs/web-data-access/src/offline-mutations/offline-mutations.browser.spec.ts#treats 404 as success when replaying a queued offline delete`, `test:apps/web-e2e/src/offline/offline-mutations.spec.ts#offline creates, edits and deletes pause across reload and resume in order reusing their Idempotency-Key`, `test:apps/web-e2e/src/offline/offline-mutations.spec.ts#an offline delete treats 404 as success when the Note was already deleted on another device`

**Bad**

```ts
// Generates a new key on reconnect and runs deletes without handling 404.
await createNote({ client, body, headers: { 'Idempotency-Key': crypto.randomUUID() } });
await deleteNote({ client, path: { id }, throwOnError: true });
```

**Good**

```ts
queryClient.setMutationDefaults(CREATE_NOTE_MUTATION_KEY, {
  scope: OFFLINE_NOTE_MUTATION_SCOPE,
  mutationFn: async (variables) => {
    const latest = resolveLatestCreateVariables(queryClient, variables);
    const { data } = await createNote({
      client,
      body: { title: latest.title, body: latest.body },
      headers: { 'Idempotency-Key': latest.idempotencyKey },
      throwOnError: true,
    });
    return data;
  },
});
```

## unsynced-note-temp-id

Assign every Unsynced Note a device-local temporary id (`temp-<uuid>`, never sent to the API as a Note id) with a visible label, merge edits made before sync into its pending create mutation, and update the detail route URL in place with `replace: true` once the API returns the real UUID.

**Reason:** Sending client-chosen ids would break C3 Core API compatibility with Go C3 (ADR 0011); queuing a separate `PATCH` against a temporary id fails on reconnect, and kicking the Owner off the Note page on sync interrupts reading or editing.

**Enforcer:** `test:libs/web-data-access/src/offline-mutations/offline-mutations.browser.spec.ts#merges edits made to an Unsynced Note into its pending create across IndexedDB reload`, `test:libs/web-feature-notes/src/offline-sync/offline-mutations.spec.tsx#creates an Unsynced Note offline with a temporary id and visible label, merges pre-sync edits into the pending create, and swaps to the API id on reconnect`, `test:apps/web/src/notes/notes-routing.spec.tsx#an Unsynced Note route loads from cache and updates the URL in place when synced`, `test:apps/web-e2e/src/offline/offline-mutations.spec.ts#an Owner creates an Unsynced Note offline, edits it before sync, and stays on its page as the URL updates in place on reconnect`

**Bad**

```ts
// Queues a PATCH against a temporary id instead of merging into the pending create.
await updateNote({ client, path: { id: tempId }, body, headers: { 'If-Match': '"1"' } });
```

**Good**

```ts
if (isTemporaryNoteId(note.id)) {
  mergeEditIntoPendingCreate(queryClient, client, {
    tempId: note.id,
    title: nextTitle,
    body: nextBody,
  });
  return;
}
```

## offline-edit-conflict-resolution

Replay queued offline edits with the `If-Match` strong ETag of the Note Version they started from, and when reconnect returns `412` or `409`, open the existing Edit Conflict dialog (never auto-merging) whether the Owner is on the Note page or elsewhere in `/notes`.

**Reason:** Silently overwriting or auto-merging prose discards changes saved from another device; surfacing queued conflicts through the same Edit Conflict choices lets the Owner inspect the newest Version beside their offline Draft or explicitly confirm an Overwrite.

**Enforcer:** `test:libs/web-feature-notes/src/offline-sync/offline-mutations.spec.tsx#replays an offline edit with the Note Version it started from and opens the Edit Conflict dialog on 412`, `test:libs/web-feature-notes/src/offline-sync/offline-mutations.spec.tsx#surfaces an offline Edit Conflict through OfflineSyncConflictHost when away from the Note page`, `test:apps/web-e2e/src/offline/offline-mutations.spec.ts#an offline edit replays with its starting Note Version and opens the Edit Conflict dialog on reconnect`

**Bad**

```ts
// Replays offline edits with If-Match: * and silently overwrites newer Versions.
await updateNote({ client, path: { id }, body, headers: { 'If-Match': '*' } });
```

**Good**

```ts
updateNote.mutate({
  id: note.id,
  title: nextTitle,
  body: nextBody,
  baseVersion: baseVersionRef.current,
  ifMatch: formatNoteEtag(baseVersionRef.current),
  queuedOffline: true,
});
```
