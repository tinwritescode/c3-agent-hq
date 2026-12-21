---
name: add-route
description: Add a TanStack Start route to apps/web following route composition, query-cache preloading, i18n, CSP, bundle-budget, and testing rules. Use whenever creating or modifying a page under apps/web/src/routes/.
---

# Add a route

Add a page to `apps/web` without breaking route composition, i18n routing, CSP, or bundle budgets.

## Read first

- `docs/rules/web-architecture.md` (`routes-compose`, `loader-fills-the-cache`)
- `docs/rules/web-i18n.md` (`texts-in-messages`, `one-folder-per-component`, `both-languages`, `vietnamese-terms`, `call-at-render`, `routes-without-locale`)
- `docs/rules/web-performance.md` (`route-budget`)
- `docs/rules/web-security.md` (`nonce-for-inline-code`, `watched-browser-contexts`)
- `docs/rules/web-testing.md` (`mock-the-network-only`, `assert-what-the-owner-sees`, `own-owner`)
- `apps/web/AGENTS.md`

## Steps

1. **Pick a valid route path** (`web-i18n/routes-without-locale`)
   - Create `apps/web/src/routes/<segment>/index.tsx` or `apps/web/src/routes/<segment>/$param.tsx`.
   - Never add a locale prefix (`/vi/...`): the router rewrites locales automatically.
   - Never name a top-level segment like a locale (two letters such as `fr`, or two letters and a dash such as `pt-br`).

2. **Add page texts in English and Vietnamese** (`web-i18n/*`)
   - Create `libs/web-i18n/messages/<page-area>/en.json` and `libs/web-i18n/messages/<page-area>/vi.json` (for example `messages/notes-page/`).
   - Prefix every key with `<page_area>_` in `snake_case`, keep the exact same keys and `{placeholders}` in both files, and use the Vietnamese glossary terms from `docs/rules/web-i18n.md`.
   - Compile messages whenever you add a new folder:
     ```bash
     bunx nx run web-i18n:generate:messages
     ```

3. **Write the route file so it only composes** (`web-architecture/routes-compose`, `web-architecture/loader-fills-the-cache`)
   - Allowed runtime imports in `apps/web/src/routes/**` (`oxlint:c3/route-files-compose`): relative paths (`.`), `@tanstack/react-router`, `zod`, and `@c3/*` **except** the root `@c3/api-contract` SDK. Move hooks, state, forms, and requests into a `libs/web-feature-*` library.
   - Keep `createFileRoute(...)` properties in TanStack Router order (`@tanstack/router/create-route-property-order`): e.g. `validateSearch`, `beforeLoad`, `loader`, `head`, `component`.
   - In `loader`, fill the query cache with generated options from `@c3/api-contract/react-query`, passing `client: api` from `context` and `staleTime: 'static'`:
     ```tsx
     loader: async ({ context: { api, queryClient } }) => {
       await queryClient.query({ ...listNotesOptions({ client: api }), staleTime: 'static' });
     },
     ```
     Omitting `client: api` uses the global client with no token/address and breaks SSR hydration.
   - In `head`, call `m.<key>()` inside the function (`web-i18n/call-at-render`), never at module scope.
   - In `component`, render feature components from `@c3/web-feature-*` and texts via `m.<key>()`. Use `<Link to="...">` and `redirect({ to: '...' })` without a locale prefix, never `<a href="/...">`.
   - Avoid inline `style` props on server-rendered JSX (`web-security/nonce-for-inline-code`).

4. **Regenerate the route tree**

   ```bash
   bunx nx run web:generate:routes
   ```

   `apps/web/src/generated/route-tree.gen.ts` is gitignored; do not commit it.

5. **Check the route bundle budget** (`web-performance/route-budget`)
   - Every new route inherits the `base` budget in `apps/web/bundle-budgets.ts`.
   - Anything imported by a route's `loader` lands in the shared entry downloaded on every route; keep loaders minimal and lazy-load heavy packages inside features.
   - Run `bunx nx run web:budget:check`. Only raise a route's budget in `apps/web/bundle-budgets.ts` with a comment explaining why if it is genuinely needed from first paint.

6. **Test the route** (`web-testing/*`, `web-security/watched-browser-contexts`)
   - Add a browser component test (`*.spec.tsx`) using `test` from `@c3/web-data-access/testing`, typed MSW handlers from `@c3/api-contract/msw`, and `renderApp('/your-path')` (plus `renderApp('/vi/your-path')` for Vietnamese) from `apps/web/src/testing/render-app.tsx`. Place the test outside `apps/web/src/routes/` (for example `apps/web/src/<area>/*.spec.tsx`) or prefix it with `-` (for example `-index.spec.tsx`) so TanStack Router's route generator does not treat it as a route file.
   - Assert visible roles, headings, labels, and text — never hooks, query keys, or internal state.
   - For a new user-facing flow, add an E2E test in `apps/web-e2e/src/` importing `test`, `expect`, and fixtures from `../harness` (never `@playwright/test`'s `test` or `browser.newContext()`).

## Verify

```bash
bun run fmt
bunx nx run rules:check
bunx nx affected -t generate:check lint lint:eslint typecheck test build budget:check
```

If you added or changed E2E scenarios, also run `TEST_DATABASE_URL=<postgres-16-url> bunx nx run web-e2e:e2e`.
