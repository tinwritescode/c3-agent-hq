---
title: API migrations
description: Forward-only SQL, deprecate before drop, and tables shared with Go C3.
---

Migrations live in `apps/api/prisma/migrations`. The API applies them at startup, while instances of the previous release still serve traffic.

## deprecate-before-drop

Drop a table or column at least one release after the code stopped using it. In the first release, mark it with `COMMENT ON` and list it in `apps/api/prisma/DEPRECATED.md`. In a later one, drop it under a `safe-drop` header naming the migration that deprecated it.

**Reason:** During a rolling deploy or a rollback, the previous release still queries the old column and fails the moment it is gone.

**Enforcer:** `test:apps/api/src/platform/database/migration-guard.spec.ts#repo prisma/migrations follow Safe-Drop Deprecate-before-Drop policy`

**Bad**

```sql
ALTER TABLE notes DROP COLUMN legacy_field;
```

**Good**

```sql
-- safe-drop: deprecated-in=00005 confirmed-unused-in-all-envs
ALTER TABLE notes DROP COLUMN legacy_field;
```

## forward-only

Write only the forward change. Undo a migration with a new one.

**Reason:** Prisma runs the whole file, and PostgreSQL reads a Goose `Down` marker as a comment. The rollback would run right after the change.

**Enforcer:** `test:apps/api/src/platform/database/migration-guard.spec.ts#repo prisma/migrations follow Safe-Drop Deprecate-before-Drop policy`

**Bad**

```sql
-- +goose Up
CREATE TABLE attachments (id UUID PRIMARY KEY);
-- +goose Down
DROP TABLE attachments;
```

**Good**

```sql
CREATE TABLE attachments (id UUID PRIMARY KEY);
```

## core-tables

Leave the columns and indexes of `notes` and `idempotency_keys` as Go C3 has them. Store data for a C3 TS Extension in its own table.

**Reason:** These two tables carry the C3 Core API. The parity script compares them with Go C3 and fails on any difference.

**Enforcer:** `ci:parity#Compare the C3 Core API with Go C3`

**Bad**

```sql
ALTER TABLE notes ADD COLUMN attachment_count INT NOT NULL DEFAULT 0;
```

**Good**

```sql
CREATE TABLE attachments (id UUID PRIMARY KEY, note_id UUID NOT NULL REFERENCES notes (id));
```
