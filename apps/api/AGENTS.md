# API

The NestJS API, on Bun and Prisma 7. Read every `docs/rules/api-*.md`, plus `docs/rules/contract.md`, before you edit.

- `src/app-bootstrap.ts` is the composition root for both entry points: `src/main.ts` (server) and `src/serverless.ts` (Vercel). Wire a new adapter there once.
- `src/test/http-test-helper.ts` starts the real app on a free port with in-memory adapters. Use it for HTTP tests.
- `src/generated` is the Prisma client. After changing `prisma/schema.prisma`, run `bunx nx run api:prisma:generate`.
- The Go engine reads and writes `notes` and `note_import_jobs` directly. When a migration touches either table, run `go-engine:test` with `TEST_DATABASE_URL` set.
- `bunx nx run api:prove:parity` needs Go C3 checked out next to this repo, or `PARITY_GO_C3_DIR`.
