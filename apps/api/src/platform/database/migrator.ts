import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { Pool } from 'pg';

import type { AppLogger } from '../logger/logger';

/**
 * Locates `prisma/migrations` from the process working directory: the API project root
 * (local runs, Docker image) or the repository root (Vercel runs `api/index.ts` from there).
 * Both paths are written as literal `process.cwd()` expressions so Vercel's file tracer
 * bundles the migrations with the serverless function.
 */
export function resolveMigrationsDir(): string {
  const projectDir = resolve(process.cwd(), 'prisma', 'migrations');
  const repoRootDir = resolve(process.cwd(), 'apps', 'api', 'prisma', 'migrations');
  return !existsSync(projectDir) && existsSync(repoRootDir) ? repoRootDir : projectDir;
}

/**
 * Same advisory lock key used by Prisma Migrate (72707369 = ASCII "Hpsi")
 * so concurrent container boots and `prisma migrate deploy` coordinate safely.
 */
const MIGRATION_ADVISORY_LOCK_ID = 72707369;

const CREATE_PRISMA_MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS _prisma_migrations (
  id                  VARCHAR(36) PRIMARY KEY NOT NULL,
  checksum            VARCHAR(64) NOT NULL,
  finished_at         TIMESTAMPTZ,
  migration_name      VARCHAR(255) NOT NULL,
  logs                TEXT,
  rolled_back_at      TIMESTAMPTZ,
  started_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_steps_count INTEGER NOT NULL DEFAULT 0
);
`;

export interface AppliedMigration {
  readonly name: string;
  readonly durationMs: number;
}

/**
 * Runs all pending SQL migrations from `prisma/migrations/<name>/migration.sql`
 * at server startup under a PostgreSQL session-level advisory lock so multiple
 * replicas booting simultaneously during rolling deployments never race.
 *
 * Records applied migrations in Prisma's `_prisma_migrations` table with SHA-256
 * checksums and verifies applied checksums on every boot.
 */
export async function runMigrations(options: {
  pool: Pool;
  migrationsDir: string;
  log?: AppLogger;
}): Promise<AppliedMigration[]> {
  const { pool, migrationsDir, log } = options;
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const migrationDirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const client = await pool.connect();
  const applied: AppliedMigration[] = [];
  const totalStart = performance.now();
  let lockAcquired = false;
  let destroyError: Error | undefined;

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
    lockAcquired = true;
    await client.query(CREATE_PRISMA_MIGRATIONS_TABLE_SQL);

    const existingResult = await client.query<{ migration_name: string; checksum: string }>(
      `SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
    );
    const appliedChecksums = new Map(
      existingResult.rows.map((row) => [row.migration_name, row.checksum]),
    );

    for (const migrationName of migrationDirs) {
      const sqlPath = join(migrationsDir, migrationName, 'migration.sql');
      const sql = await readFile(sqlPath, 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');

      const existingChecksum = appliedChecksums.get(migrationName);
      if (existingChecksum !== undefined) {
        if (existingChecksum !== checksum) {
          throw new Error(
            `migration "${migrationName}" checksum mismatch (applied: ${existingChecksum}, local: ${checksum}); never modify an already-applied migration`,
          );
        }
        continue;
      }

      const id = randomUUID();
      const startedAt = performance.now();

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count)
           VALUES ($1, $2, NOW(), $3, 1)`,
          [id, checksum, migrationName],
        );
        await client.query('COMMIT');
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          destroyError =
            rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
          log?.error(
            { migration: migrationName, err: rollbackErr },
            'migration rollback failed; discarding pg client',
          );
        }
        throw new Error(
          `apply database migration "${migrationName}": ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }

      const durationMs = Math.round(performance.now() - startedAt);
      applied.push({ name: migrationName, durationMs });
      log?.info(
        { migration: migrationName, duration_ms: durationMs },
        'applied database migration',
      );
    }

    if (applied.length === 0) {
      log?.info('database schema is up to date');
    } else {
      log?.info(
        {
          applied: applied.length,
          total_duration_ms: Math.round(performance.now() - totalStart),
        },
        'database migrations completed',
      );
    }

    return applied;
  } finally {
    if (lockAcquired && !destroyError) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
      } catch (unlockErr) {
        destroyError = unlockErr instanceof Error ? unlockErr : new Error(String(unlockErr));
        log?.error(
          { err: unlockErr },
          'failed releasing migration advisory lock; discarding pg client',
        );
      }
    }
    client.release(destroyError);
  }
}
