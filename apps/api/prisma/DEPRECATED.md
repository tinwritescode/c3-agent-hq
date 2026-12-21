# Safe Schema Removal Policy (Expand–Contract / Deprecate-before-Drop)

## Rule: NEVER `DROP TABLE` or `DROP COLUMN` in the same release that removes TypeScript code

During a rolling deployment (or an emergency rollback), older application instances still run while the new version boots and auto-migrates the database. If the new release immediately executes `DROP TABLE` or `DROP COLUMN`, older instances will immediately fail with `ERROR: relation/column does not exist`.

Therefore, removing any table or column is ALWAYS a **two-release process**:

### Phase 1 — Release N: Remove Application Logic & Mark Deprecated (Keep Schema)

1. Remove all TypeScript/Prisma reads & writes referencing the table or column (mark the Prisma model `@@ignore` or make columns nullable first if removing a `NOT NULL` column).
2. Add a forward Prisma migration (`prisma/migrations/<version>_<name>/migration.sql`) that **marks** the table/column as deprecated using PostgreSQL `COMMENT ON` (no `DROP`!):
   ```sql
   COMMENT ON TABLE legacy_widgets IS
     'DEPRECATED(2026-12-15): unused since v1.2.0 — safe to drop in v1.3.0+';
   ```
3. Record the table/column in the **Deprecated Registry** table below.
4. Deploy Release N to **all environments** (dev → staging → production) and confirm zero old instances remain and rollback to Release N-1 is no longer needed.

### Phase 2 — Release N+1: Physical Drop (Enforced by Automated Test Guard)

1. Once all environments run Release N cleanly, add a cleanup migration with an explicit confirmation header:
   ```sql
   -- safe-drop: deprecated-in=00002 confirmed-unused-in-all-envs
   DROP TABLE IF EXISTS legacy_widgets;
   ```
2. Remove the `@@ignore` model from `prisma/schema.prisma` and remove the item from the Deprecated Registry below.

> **Automated Enforcement:** `src/platform/database/migration-guard.spec.ts` scans every `prisma/migrations/*/migration.sql` during `bun test`. Any `DROP TABLE`, `DROP COLUMN`, or PostgreSQL shorthand `ALTER TABLE ... DROP <col>` without `-- safe-drop: deprecated-in=<version> confirmed-unused-in-all-envs` referencing an earlier migration version automatically **fails tests and CI**.

---

## Deprecated Registry

| Object (Table / Column) | Deprecated In Migration                   | Code Removed In Release | Target Drop Release     | Notes                                             |
| ----------------------- | ----------------------------------------- | ----------------------- | ----------------------- | ------------------------------------------------- |
| `users`                 | `00005_deprecate_self_hosted_auth_tables` | Clerk auth migration    | Next release (`00006+`) | Replaced by managed Clerk auth (`@clerk/backend`) |
| `user_identities`       | `00005_deprecate_self_hosted_auth_tables` | Clerk auth migration    | Next release (`00006+`) | Replaced by managed Clerk auth                    |
| `auth_challenges`       | `00005_deprecate_self_hosted_auth_tables` | Clerk auth migration    | Next release (`00006+`) | Replaced by managed Clerk auth                    |
| `oidc_auth_states`      | `00005_deprecate_self_hosted_auth_tables` | Clerk auth migration    | Next release (`00006+`) | Replaced by managed Clerk auth                    |
| `oidc_exchange_codes`   | `00005_deprecate_self_hosted_auth_tables` | Clerk auth migration    | Next release (`00006+`) | Replaced by managed Clerk auth                    |
| `refresh_tokens`        | `00005_deprecate_self_hosted_auth_tables` | Clerk auth migration    | Next release (`00006+`) | Replaced by managed Clerk auth                    |

> **Data cutover note:** Prior self-hosted auth existed only in demo/reference environments (no production user migration needed). Existing demo rows in `notes` owned by legacy UUID `owner_id` values are intentionally left untouched and will not match Clerk `user_*` subjects.
>
> **Prisma schema note:** The Phase-1 `@@ignore` models in `prisma/schema.prisma` intentionally omit legacy foreign keys and the partial unique index `idx_auth_challenges_active_email` (`WHERE consumed_at IS NULL`) because zero application code touches them; all physical DDL lives in `prisma/migrations/00004_*` and `00005_*` until Release N+1 drops them.
