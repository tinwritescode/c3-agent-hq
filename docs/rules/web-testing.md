---
title: Web testing
description: Component tests against MSW, and Playwright tests against the real API.
---

A `*.spec.tsx` file runs in headless Chromium with MSW answering for the API. `apps/web-e2e` drives the built app against the real API and a fresh database.

## mock-the-network-only

In a component test, answer requests with the generated handlers from `@c3/api-contract/msw`, through the `api` fixture. Render with `renderWithApi` for a feature, or `renderApp` for a route. Do not mock hooks, query options or our own modules.

**Reason:** The client, cache and retry policy are then part of the test. The handlers take their types from the contract, so an answer the API cannot give does not compile. The fixture fails a test that calls the API without a handler.

**Enforcer:** `manual`

**Bad**

```tsx
vi.mock('@c3/api-contract/react-query', () => ({ listNotesOptions: () => fakeOptions }));
```

**Good**

```tsx
api.use(handleListNotes({ body: aNotePage([aNote({ title: 'Groceries' })]) }));
const screen = await renderWithApi(<NoteList />);
await expect.element(screen.getByText('Groceries')).toBeVisible();
```

## assert-what-the-owner-sees

Find elements by role, label or text, and assert what is on the screen. Do not assert on query keys, internal state or how often a function ran.

**Reason:** Such a test survives a rewrite of the component and fails when the screen breaks.

**Enforcer:** `manual`

**Bad**

```ts
expect(queryClient.getQueryData(listNotesQueryKey())).toBeDefined();
```

**Good**

```ts
await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
```

## own-owner

In an E2E test, sign in with the `owner` fixture and seed with `seedNotes`. Reach the stack only through fixtures: `openDevice` for a second browser, `otherOwner` for somebody else.

**Reason:** All tests share one API and one database and run in parallel. An Owner of its own is what keeps a test apart from the others.

**Enforcer:** `manual`

**Bad**

```ts
await page.goto(`http://localhost:3000/notes`);
```

**Good**

```ts
test('an Owner sees their Notes', async ({ page, owner }) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  await page.goto('/notes');
  await expect(page.getByText('Groceries')).toBeVisible();
});
```
