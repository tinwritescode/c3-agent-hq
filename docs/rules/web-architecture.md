---
title: Web architecture
description: Routes compose, features own behaviour, loaders fill the query cache.
---

`apps/web` holds routes and what only a running app needs: environment, sign-in, error pages. Everything else is a library; `docs/rules/workspace.md` says which may import which.

## routes-compose

In `src/routes/`, a loader fills the query cache and the component renders features. Hooks, state, forms and requests belong in a `libs/web-feature-*` library.

**Reason:** A feature can then be tested without the router and placed on another page. Tickets that work side by side also change different files.

**Enforcer:** `oxlint:c3/route-files-compose`

**Bad**

```tsx
import { useState } from 'react';

function NotesPage() {
  const [filter, setFilter] = useState('');
  return <NoteTable filter={filter} onFilter={setFilter} />;
}
```

**Good**

```tsx
import { NoteList } from '@c3/web-feature-notes';
import { m } from '@c3/web-i18n';

function NotesPage() {
  return (
    <main>
      <h1>{m.notes_page_heading()}</h1>
      <NoteList />
    </main>
  );
}
```

## loader-fills-the-cache

Load what the page needs with the generated options and `staleTime: 'static'`. Read it in the feature with `useSuspenseQuery` and the same options.

**Reason:** The server then sends the page with its data, and the browser starts from that data without asking again. `'static'` keeps cached data on navigation, and the component refetches it when it is stale.

**Enforcer:** `test:apps/web-e2e/src/notes/list-notes.spec.ts#the browser takes over without asking the API again, then keeps the list fresh`

**Bad**

```tsx
export const Route = createFileRoute('/notes/')({
  loader: async ({ context }) => ({ notes: await listNotes({ client: context.api }) }),
});
```

**Good**

```tsx
export const Route = createFileRoute('/notes/')({
  loader: async ({ context: { api, queryClient } }) => {
    await queryClient.infiniteQuery({
      ...listNotesInfiniteOptions({ client: api }),
      staleTime: 'static',
    });
  },
});
```

## validated-search-params

Validate every route's search params with a Zod schema whose fields fall back to defaults with `.catch(...)`, and strip defaults with `stripSearchParams`.

**Reason:** Shared or mistyped links still open cleanly instead of throwing a route error, and default views stay bookmarkable without noisy query strings.

**Enforcer:** `test:apps/web/src/notes/notes-routing.spec.tsx#invalid search params fall back to defaults`

**Bad**

```tsx
const notesSearchSchema = z.object({
  sort: z.enum(['newest', 'oldest', 'title']),
});
```

**Good**

```tsx
const notesSearchSchema = z.object({
  q: z
    .union([z.string(), z.number().transform(String)])
    .optional()
    .transform((value) => value?.trim() ?? '')
    .catch(''),
  sort: z
    .enum(['newest', 'oldest', 'title'])
    .optional()
    .transform((value) => value ?? 'newest')
    .catch('newest'),
});
```

## not-found-for-missing-records

In a detail route's loader, check path params and turn a `not-found` or `invalid` `ApiFailure` into TanStack Router's `notFound()`. Let server and network failures throw to the route error boundary.

**Reason:** A stale or foreign link then shows the router's not-found page with HTTP 404 instead of a generic crash page, while real outages still show a request id and a retry button.

**Enforcer:** `test:apps/web/src/notes/notes-routing.spec.tsx#a missing Note shows the router not-found page`

**Bad**

```tsx
loader: async ({ context: { api, queryClient }, params: { noteId } }) => {
  return queryClient.query({ ...getNoteOptions({ client: api, path: { id: noteId } }), staleTime: 'static' });
},
```

**Good**

```tsx
loader: async ({ context: { api, queryClient }, params: { noteId } }) => {
  if (!noteIdSchema.safeParse(noteId).success) {
    throw notFound();
  }
  try {
    return await queryClient.query({
      ...getNoteOptions({ client: api, path: { id: noteId } }),
      staleTime: 'static',
    });
  } catch (error) {
    const failure = apiFailure(error);
    if (failure?.kind === 'not-found' || failure?.kind === 'invalid') {
      throw notFound();
    }
    throw error;
  }
},
```

## delayed-pending-ui

Set `defaultPendingMs` and `defaultPendingMinMs` on the router in `apps/web/src/app-router.tsx` and attach lightweight `pendingComponent` skeletons to routes.

**Reason:** Fast responses render straight to content with no skeleton flash, while slow responses hold their pending state long enough to feel calm.

**Enforcer:** `test:apps/web/src/notes/notes-routing.spec.tsx#pending UI does not flash for fast responses`

**Bad**

```tsx
export function createAppRouter(options: AppRouterOptions) {
  return createRouter({ ...options, defaultPendingMs: 0 });
}
```

**Good**

```tsx
export function createAppRouter(options: AppRouterOptions) {
  return createRouter({ ...options, defaultPendingMs: 200, defaultPendingMinMs: 300 });
}
```

## page-head-metadata

Every page route sets a localized `<title>` and preview metadata (`description`, `og:title`, `og:description`, `twitter:card`) with `pageHead` from `apps/web/src/seo/page-head.ts`.

**Reason:** Browser tabs, bookmarks and shared links show meaningful titles and previews in the page's language.

**Enforcer:** `test:apps/web/src/seo/page-head.spec.tsx#every page route sets a title and preview metadata`

**Bad**

```tsx
export const Route = createFileRoute('/notes/$noteId')({
  component: NotePage,
});
```

**Good**

```tsx
export const Route = createFileRoute('/notes/$noteId')({
  head: ({ loaderData }) =>
    pageHead({
      title: loaderData
        ? m.note_page_title({ title: loaderData.title })
        : m.note_page_not_found_title(),
      description: notePreview(loaderData?.body) || m.note_page_description(),
      type: 'article',
    }),
  component: NotePage,
});
```
