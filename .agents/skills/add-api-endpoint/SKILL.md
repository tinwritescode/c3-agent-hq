---
name: add-api-endpoint
description: Add a C3 TS Extension endpoint in apps/api following vertical-slice layer rules, OpenAPI surface tagging, RFC 9457 problem responses, contract regeneration, and real-server tests. Use when adding or modifying an HTTP operation in apps/api.
---

# Add an API endpoint

Add an HTTP operation to `apps/api` while preserving vertical-slice boundaries, C3 Core API parity with Go C3, accurate OpenAPI 3.1 docs, and the generated web contract.

## Read first

- `docs/rules/api-architecture.md` (`domain-imports`, `slice-direction`)
- `docs/rules/api-http.md` (`surface-tag`, `core-parity`, `problem-responses`)
- `docs/rules/contract.md` (`regenerate`)
- `docs/rules/testing.md` (`no-focused-tests`, `real-dependencies`, `free-ports`)
- `docs/rules/typescript.md` (`no-any`, `exhaustive-switch`)
- `docs/adr/0007-core-api-and-extensions.md`
- `GLOSSARY.md` and `apps/api/AGENTS.md`

## Steps

1. **Keep the C3 Core API frozen** (`api-http/surface-tag`, `api-http/core-parity`)
   - Every new operation is a **C3 TS Extension** and must be decorated with `@TsExtension()` from `apps/api/src/platform/httpserver/api-surface.ts`.
   - Never add or alter `@CoreApi()` operations unless Go C3 changed first (`ci:parity` compares C3 Core API wire behaviour against Go C3).

2. **Place code in the right vertical-slice layer** (`api-architecture/domain-imports`, `api-architecture/slice-direction`)
   Work in `apps/api/src/modules/<feature>/` (or create a new slice):
   - `domain/`: models, domain errors, port/repository interfaces, in-memory adapters for fast tests, and domain services. Import **only** `domain/`, `node:*`, `platform/logger`, and `platform/pagination` (`oxlint:c3/slice-layers`).
   - `infrastructure/`: Prisma repositories and external adapters implementing `domain/` interfaces. Never imported by `domain/` or `presentation/`.
   - `presentation/`: NestJS controller and `nestjs-zod` DTOs (`createZodDto(...)`). Import `domain/` and `platform/`, never `infrastructure/`.
   - `<feature>.module.ts`: `DynamicModule` (`register(options)`) wiring interfaces to implementations, with in-memory defaults when optional.

3. **Wire new slices or adapters at the composition roots** (`apps/api/AGENTS.md`)
   - `apps/api/src/app.module.ts`: accept new ports in `AppModuleOptions` and register the slice module in `AppModule.forRoot(...)`.
   - `apps/api/src/app-bootstrap.ts`: instantiate real Prisma/external adapters once (shared by `src/main.ts` and `src/serverless.ts`).
   - `apps/api/src/openapi-document.ts` and `apps/api/src/test/http-test-helper.ts`: wire in-memory adapters so OpenAPI export and HTTP tests run with no database.

4. **Define DTOs and controller decorators** (`api-http/surface-tag`, `api-http/problem-responses`)
   - Put request/query/param/response Zod schemas and `createZodDto(...)` classes in `presentation/*.dto.ts` (single source of truth for runtime 422 validation and OpenAPI 3.1).
   - On the controller handler:
     - Declare static sub-paths (such as `@Get('export.csv')` or `@Post('imports')`) **before** parameterized routes (`@Get(':id')`), or NestJS matches `:id` first.
     - Use `@RequireBearerAuth()` and `@CurrentPrincipal()` on authenticated routes, scoping every query and mutation to `parseOwnerId(principal.user_id)`.
     - Pass `getRequestCancellation(req)` (`signal`, `timeoutMs`) into domain service calls.
     - Add `@TsExtension()` and `@ApiOperation({ operationId: '<kebab-case>', summary, description })`.
     - Add the success response decorator (`@ApiOkResponse`, `@ApiCreatedResponse`, `@ApiAcceptedResponse`, or `@ApiNoContentResponse`) with its DTO type and any response headers.
     - List handler-raised error statuses with `@ApiProblemResponses(...)`. Do not repeat statuses added automatically by `documentHttpStack` in `apps/api/src/platform/httpserver/problem-responses.ts` (`500`, `503`, `429` on rate-limited paths, `401` on secured routes, `400`/`413`/`415` on body routes, `422` on body/parameter routes, `409` on idempotent routes).
     - If you document a new custom response header, add it to `EXPOSED_CORS_HEADERS` in `apps/api/src/platform/httpserver/http-setup.ts`, or `openapi-document.spec.ts` will fail.
     - Translate domain errors in one `mapDomainError` method with an exhaustive `switch` (`typescript/exhaustive-switch`) into `ProblemDetailsException` or `internalServerProblem(...)`.

5. **Cover the operation in `openapi-document.spec.ts`** (`api-http/problem-responses`)
   - Add live requests in `apps/api/src/openapi-document.spec.ts` (`reads, writes and client errors`, and `server failures and timeouts` if applicable) using `expectCase('<operationId>', <status>, res)` for the success response and every handler-raised problem status.

6. **Write tests at the right seams** (`testing/*`)
   - `domain/*.spec.ts`: fast unit tests using in-memory adapters.
   - `presentation/*.spec.ts`: HTTP tests against a real NestJS server on an ephemeral port using `startTestServer()` from `apps/api/src/test/http-test-helper.ts`.
   - `infrastructure/*.spec.ts`: integration tests against real PostgreSQL 16 (gated on `TEST_DATABASE_URL`, never mocking Prisma).

7. **Regenerate `@c3/api-contract`** (`contract/regenerate`)
   Follow the `regenerate-contract` skill:
   ```bash
   bunx nx run api-contract:generate
   ```
   Commit `libs/api-contract/src/generated` in the same change.

## Verify

```bash
bun run fmt
bunx nx run rules:check
bunx nx affected -t generate:check lint lint:eslint typecheck test build budget:check
```

If you added Prisma repository tests, also run `TEST_DATABASE_URL=<postgres-16-url> bunx nx run api:test`.
