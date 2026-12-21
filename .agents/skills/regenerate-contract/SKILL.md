---
name: regenerate-contract
description: Regenerate libs/api-contract/src/generated from the API's OpenAPI 3.1 document and update affected web consumers and tests. Use after any change to API routes, DTOs, status codes, or response headers, or when api-contract:generate:check fails.
---

# Regenerate the API contract

Keep `@c3/api-contract` (fetch SDK, Zod schemas, TanStack Query options, MSW handlers, and `openapi.json`) in sync with `apps/api` (ADR 0003).

## Read first

- `docs/rules/contract.md` (`regenerate`, `no-hand-written-contract`)
- `libs/api-contract/README.md`
- `docs/adr/0003-api-owns-the-contract.md`

## Steps

1. **Generate from the API's OpenAPI document** (`contract/regenerate`)

   ```bash
   bunx nx run api-contract:generate
   ```
   - This runs `api:prisma:generate` -> `api:openapi` -> `hey-api` code generation. No database is required.
   - Never hand-edit any file under `libs/api-contract/src/generated/`. If generated output looks wrong, fix the controller decorators or `nestjs-zod` DTOs in `apps/api` (or the generator scripts in `libs/api-contract/scripts/`) and re-run.

2. **Inspect the generated diff**

   ```bash
   git status -s libs/api-contract/src/generated
   git diff libs/api-contract/src/generated
   ```

   Confirm the expected changes appear across:
   - `@c3/api-contract` — SDK functions, request/response types, response header maps
   - `@c3/api-contract/react-query` — query/infinite/mutation options and query key factories
   - `@c3/api-contract/zod` — request and response Zod schemas
   - `@c3/api-contract/msw` — typed MSW request handlers (`handle<OperationName>`)
   - `libs/api-contract/src/generated/openapi.json` — also used as a lint input by `c3/no-hand-written-contract`

3. **Update downstream consumers and test helpers**
   - Update any affected code in `libs/web-data-access`, `libs/web-feature-*`, `apps/web`, and test factories (`libs/web-data-access/src/testing/`) or MSW handlers where types changed.
   - Never copy API shapes or query keys by hand; import from `@c3/api-contract` or derive with `Pick`, `Omit`, or `.extend` (`contract/no-hand-written-contract`).

4. **Run the contract checks and tests**

   ```bash
   bunx nx run api-contract:generate:check
   bunx nx run api-contract:test
   ```

   `api-contract:test` runs against the in-memory API server and needs no database.

5. **Commit generated files alongside the API change**
   Stage `libs/api-contract/src/generated` together with the `apps/api` change so CI's `generate:check` and web typechecks pass in the same pull request.

## Verify

```bash
bun run fmt
bunx nx run rules:check
bunx nx affected -t generate:check lint lint:eslint typecheck test build budget:check
```
