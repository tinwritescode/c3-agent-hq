---
name: add-migration
description: Add a forward-only Prisma SQL migration in apps/api following core-table isolation, Safe-Drop Deprecate-before-Drop, Prisma schema sync, and migration-guard verification. Use whenever changing the PostgreSQL schema.
---

# Add a migration

Add a zero-downtime, forward-only PostgreSQL migration owned by Prisma in `apps/api`.

## Read first

- `docs/rules/api-migrations.md` (`deprecate-before-drop`, `forward-only`, `core-tables`)
- `apps/api/prisma/DEPRECATED.md`
- `apps/api/AGENTS.md`
- `docs/adr/0007-core-api-and-extensions.md`

## Steps

1. **Leave C3 Core API tables untouched** (`api-migrations/core-tables`)
   - Never alter columns or indexes of `notes` or `idempotency_keys` (Go C3 owns their schema and `ci:parity` fails on any difference).
   - Store data for any C3 TS Extension in its own new table (referencing `notes (id)` if needed).

2. **Create a forward-only migration file** (`api-migrations/forward-only`)
   - Check the highest version number in `apps/api/prisma/migrations/` and create:
     `apps/api/prisma/migrations/<next-5-digit-version>_<snake_case_name>/migration.sql`
   - Write only forward SQL (prefer `IF NOT EXISTS` / `IF EXISTS` where safe). Never include `-- +goose Down` or rollback statements. To undo a change later, add a new forward migration.

3. **If removing a table or column, follow Deprecate-before-Drop** (`api-migrations/deprecate-before-drop`)
   Never `DROP TABLE`, `ALTER TABLE ... DROP COLUMN`, or shorthand `ALTER TABLE ... DROP <col>` in the same release that removes application code.
   - **Release N (deprecate, do not drop):**
     1. Remove all TypeScript/Prisma reads and writes; mark the Prisma model `@@ignore` (or make a removed `NOT NULL` column nullable first).
     2. Add a migration marking the object deprecated with `COMMENT ON TABLE/COLUMN ... IS 'DEPRECATED(...): ...';` (no `DROP`).
     3. Add the object to the Deprecated Registry in `apps/api/prisma/DEPRECATED.md`.
   - **Release N+1 (safe physical drop, after all environments run Release N):**
     1. Start the cleanup migration with:
        ```sql
        -- safe-drop: deprecated-in=<earlier-version> confirmed-unused-in-all-envs
        DROP TABLE IF EXISTS <table_name>;
        ```
     2. Remove the `@@ignore` model from `apps/api/prisma/schema.prisma` and delete its row from `apps/api/prisma/DEPRECATED.md`.

4. **Update the Prisma schema and regenerate the client**
   - Update `apps/api/prisma/schema.prisma` to match the new SQL schema.
   - Validate and regenerate:
     ```bash
     bunx nx run api:prisma:validate
     bunx nx run api:prisma:generate
     ```
   - `apps/api/src/generated/` is gitignored; never commit it.

5. **Run the migration guard and database tests**
   - Verify the safe-drop and forward-only guard:
     ```bash
     bunx nx run api:test:guard
     ```
   - Run API tests against a throwaway PostgreSQL 16 database to apply migrations and test Prisma repositories:
     ```bash
     TEST_DATABASE_URL=<postgres-16-url> bunx nx run api:test
     ```
   - If the migration touches `notes` or `note_import_jobs`, also run Go engine tests (`apps/api/AGENTS.md`):
     ```bash
     TEST_DATABASE_URL=<postgres-16-url> bunx nx run go-engine:test
     ```

## Verify

```bash
bun run fmt
bunx nx run api:prisma:validate
bunx nx run rules:check
bunx nx affected -t generate:check lint lint:eslint typecheck test build budget:check
```
