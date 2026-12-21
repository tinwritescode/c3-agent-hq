# Go engine

An optional companion to the API: it streams Note Exports and runs Note Import Jobs. The API works without it, in TypeScript.

- The API owns the schema. Write migrations in `apps/api/prisma/migrations`, following `docs/rules/api-migrations.md`; the tests here apply them.
- A change to an `/internal/*` route or to the CSV format needs the same change in the API: `apps/api/src/modules/note/infrastructure/go-engine-note-exporter.ts` calls the engine, and `note-export.port.ts` in `domain/` holds the TypeScript version.
- `bunx nx run go-engine:test` runs with the race detector. Its worker tests need `TEST_DATABASE_URL`.
