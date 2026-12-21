---
name: add-web-feature
description: Add a new libs/web-feature-* library or a component inside an existing web feature following Nx module boundaries, generated contract hooks, error handling, i18n, and browser component tests. Use when implementing web UI behaviour, forms, or data views.
---

# Add a web feature

Create a `libs/web-feature-<name>` library or add a component to an existing feature library while respecting Nx boundaries, generated contract types, i18n, and browser tests.

## Read first

- `docs/rules/workspace.md` (`project-tags`, `module-boundaries`)
- `docs/rules/web-architecture.md` (`routes-compose`, `loader-fills-the-cache`)
- `docs/rules/web-data.md` (`one-error-type`, `request-id-on-failure`, `query-defaults`)
- `docs/rules/web-i18n.md` (`texts-in-messages`, `one-folder-per-component`, `both-languages`, `vietnamese-terms`, `call-at-render`)
- `docs/rules/contract.md` (`no-hand-written-contract`)
- `docs/rules/web-testing.md` (`mock-the-network-only`, `assert-what-the-owner-sees`)
- `apps/web/AGENTS.md`

## Steps

1. **Choose the feature library**
   - Put a new use case in `libs/web-feature-<name>` (directly under `libs/`, where Bun workspaces, `apps/web/Dockerfile`, and Tailwind's `@source '../../../../libs/web-*/src/**/*.{ts,tsx}'` in `apps/web/src/styles/app.css` look).
   - If extending an existing use case, skip Step 2 and add a subfolder under `libs/web-feature-<existing>/src/<component>/`.

2. **Scaffold a new `libs/web-feature-<name>` library** (`workspace/project-tags`)
   Match `libs/web-feature-notes/`:
   - `package.json`:
     - `"name": "@c3/web-feature-<name>"`, `"private": true`, `"type": "module"`, `"exports": { ".": "./src/index.ts" }`.
     - Scripts: `"typecheck": "tsc --noEmit"`, `"typecheck:tsgo": "tsgo --noEmit"`, `"lint:eslint": "eslint ."` (required for TanStack Query's type-aware ESLint rule), `"test": "vitest run"`.
     - `"nx": { "name": "web-feature-<name>", "tags": ["scope:web", "type:feature"] }`.
     - Dependencies: `"@c3/api-contract": "workspace:*"`, `"@c3/web-data-access": "workspace:*"`, `"@c3/web-i18n": "workspace:*"`, `"@c3/web-ui": "workspace:*"`, `"@tanstack/react-query"`, `"react"`.
     - DevDependencies: `"@c3/web-util": "workspace:*"`, `"@types/react"`, `"@types/react-dom"`, `"react-dom"`, `"vitest"`, `"vitest-browser-react"`.
   - `tsconfig.json`:
     ```json
     {
       "extends": "../web-util/tsconfig.web.json",
       "include": ["src/**/*.ts", "src/**/*.tsx", "vitest.config.ts"]
     }
     ```
   - `vitest.config.ts`:
     ```ts
     import { defineWebTestConfig } from '@c3/web-util/vite';

     export default defineWebTestConfig();
     ```
   - `src/index.ts`: export the feature's public components.
   - When `apps/web` uses the new library, add `"@c3/web-feature-<name>": "workspace:*"` to `apps/web/package.json` and run `bun install` so workspace links and `bun.lock` stay in sync (Docker builds run `bun install --frozen-lockfile`).

3. **Respect module boundaries** (`workspace/module-boundaries`)
   - A `scope:web`, `type:feature` project may import only `scope:web` or `scope:shared` projects of type `data-access`, `ui`, or `util`.
   - Never import another `type:feature` library (compose two features in a route instead) or any `scope:api` project.
   - Always import workspace libraries by package name (`@c3/...`), never by relative path across projects.

4. **Implement data, errors, UI, and i18n**
   - Fetch and mutate with `useApiClient()` from `@c3/web-data-access/api-client` and generated options from `@c3/api-contract/react-query` (`useSuspenseQuery` for data preloaded by a route loader). Never hand-write query keys, request types, or response types (`contract/no-hand-written-contract`).
   - Rely on `createQueryClient` defaults; add an inline comment explaining any query-level override (`web-data/query-defaults`).
   - Parse caught errors with `apiFailure(error)` from `@c3/web-data-access/errors` and handle `failure.kind` with an exhaustive `switch` (`web-data/one-error-type`, `typescript/exhaustive-switch`). Show `failure.requestId` on server/unexpected errors and never expose `failure.detail` (`web-data/request-id-on-failure`).
   - Add UI primitives in `libs/web-ui` when needed (`cd libs/web-ui && bunx shadcn@latest add <name> --yes`) and move any hard-coded English texts from generated components into `libs/web-i18n/messages/`.
   - Give each component its own message folder `libs/web-i18n/messages/<component>/{en,vi}.json`, prefixing every key with `<component>_`, following `docs/rules/web-i18n.md`, and run:
     ```bash
     bunx nx run web-i18n:generate:messages
     ```
   - Always call `m.<key>()` inside render/handlers, never at module scope (`web-i18n/call-at-render`).
   - If the feature talks to a new external origin, declare its env var in `apps/web/src/env/` and register its origin in `apps/web/src/security/csp-sources.ts` (`web-security/csp-sources-in-one-place`, `web-env/env-module`).

5. **Write browser component tests** (`web-testing/*`)
   - Colocate `<component>.spec.tsx` next to `<component>.tsx`.
   - Import `test`, `renderWithApi`, and test data factories from `@c3/web-data-access/testing`, and typed MSW handlers from `@c3/api-contract/msw`.
   - Intercept only the network with `api.use(...)`; never mock hooks, query options, or internal modules.
   - Assert what the Owner sees (`getByRole`, `getByLabelText`, `getByText`). Use `setTestLocale('vi')` from `@c3/web-i18n/testing` to verify Vietnamese text.

## Verify

```bash
bun run fmt
bunx nx run rules:check
bunx nx affected -t generate:check lint lint:eslint typecheck test build budget:check
```
