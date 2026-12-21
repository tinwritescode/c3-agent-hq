import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { LocalTokenManager } from '../../../platform/auth/local-token-manager';
import { runMigrations } from '../../../platform/database/migrator';
import { PrismaService } from '../../../platform/database/prisma.service';
import { createSilentLogger } from '../../../platform/logger/logger';
import { createTestConfig, startTestServer } from '../../../test/http-test-helper';
import {
  NoteConflictError,
  NoteNotFoundError,
  parseNoteId,
  parseOwnerId,
  toNoteJson,
} from '../domain/note.model';
import { NoteService } from '../domain/note.service';

import { PrismaNoteRepository } from './prisma-note.repository';

describe('PrismaNoteRepository PostgreSQL integration', () => {
  test('auto-migrations + prisma migrate deploy interop, BOLA, partial PATCH, microsecond pagination, and REQUEST_TIMEOUT DB cancellation', async () => {
    const dbUrl = process.env['TEST_DATABASE_URL'];
    if (!dbUrl) {
      return;
    }

    const prisma = new PrismaService({
      databaseUrl: dbUrl,
      dbMaxConns: 5,
      dbMinConns: 0,
      dbMaxConnLifetimeMs: 5 * 60 * 1000,
      dbMaxConnIdleTimeMs: 60 * 1000,
      dbConnectTimeoutMs: 5_000,
    });
    await prisma.connect();

    try {
      const migrationsDir = resolve(process.cwd(), 'prisma', 'migrations');
      // 1. Verify startup auto-migration runs cleanly, is idempotent, and detects modified checksums.
      await runMigrations({ pool: prisma.pool, migrationsDir });
      const secondRun = await runMigrations({ pool: prisma.pool, migrationsDir });
      expect(secondRun).toHaveLength(0);

      // 1b. Verify 100% interoperability with `bunx prisma migrate deploy` on the same _prisma_migrations table.
      const deployCheck = Bun.spawnSync(['bunx', 'prisma', 'migrate', 'deploy'], {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: dbUrl },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const deployOutput = `${deployCheck.stdout.toString('utf8')}\n${deployCheck.stderr.toString('utf8')}`;
      expect(deployCheck.exitCode).toBe(0);
      expect(deployOutput).toContain('No pending migrations to apply');

      // 1c. Tampering with an already-applied migration checksum must fail fast at startup.
      const origChecksumRow = await prisma.pool.query<{ checksum: string }>(
        `SELECT checksum FROM _prisma_migrations WHERE migration_name = '00001_create_notes'`,
      );
      const origChecksum = origChecksumRow.rows[0]?.checksum;
      expect(origChecksum).toBeDefined();
      try {
        await prisma.pool.query(
          `UPDATE _prisma_migrations SET checksum = '0000000000000000' WHERE migration_name = '00001_create_notes'`,
        );
        await expect(runMigrations({ pool: prisma.pool, migrationsDir })).rejects.toThrow(
          'checksum mismatch',
        );
      } finally {
        if (origChecksum) {
          await prisma.pool.query(
            `UPDATE _prisma_migrations SET checksum = $1 WHERE migration_name = '00001_create_notes'`,
            [origChecksum],
          );
        }
      }
      await runMigrations({ pool: prisma.pool, migrationsDir });

      const repo = new PrismaNoteRepository(prisma);
      const svc = new NoteService({ repo, log: createSilentLogger() });
      const alice = parseOwnerId('alice');
      const bob = parseOwnerId('bob');

      // 2. CRUD, canonical RFC3339 timestamp parity between POST and GET, BOLA, and partial PATCH.
      const created = await svc.create({
        ownerId: alice,
        title: 'PostgreSQL Integration',
        body: 'Preserved across partial PATCH',
      });

      const got = await svc.get({ ownerId: alice, id: created.id });
      expect(got.id).toBe(created.id);
      expect(got.ownerId).toBe(alice);
      expect(got.version).toBe(1);
      expect(toNoteJson(got).created_at).toBe(toNoteJson(created).created_at);

      // BOLA/IDOR isolation at SQL layer: bob cannot read alice's row.
      await expect(svc.get({ ownerId: bob, id: created.id })).rejects.toBeInstanceOf(
        NoteNotFoundError,
      );

      // Partial PATCH (title only) preserves existing body and increments version.
      const updated = await svc.update({
        id: created.id,
        ownerId: alice,
        title: 'PostgreSQL Updated',
        precondition: { kind: 'versions', versions: [1] },
      });
      expect(updated.version).toBe(2);
      expect(updated.body).toBe('Preserved across partial PATCH');

      // Stale version -> NoteConflictError.
      await expect(
        svc.update({
          id: created.id,
          ownerId: alice,
          title: 'Stale Update',
          precondition: { kind: 'versions', versions: [1] },
        }),
      ).rejects.toBeInstanceOf(NoteConflictError);

      // 3. Real PostgreSQL REQUEST_TIMEOUT cancellation:
      //    Lock the row in a separate transaction, fire a PATCH with a 120ms REQUEST_TIMEOUT,
      //    verify client gets 503 AND after releasing the row lock, PostgreSQL rolled back /
      //    canceled the UPDATE so version remains 2 (no phantom commit after 503).
      const timeoutCfg = createTestConfig({
        requestTimeoutMs: 120,
        jwtSecret: 'pg-timeout-cancel-secret-32bytes!',
        jwtIssuer: 'c3-pg-timeout',
      });
      const tokenManager = new LocalTokenManager({
        secret: timeoutCfg.jwtSecret,
        issuer: timeoutCfg.jwtIssuer,
        ttlMs: timeoutCfg.jwtTtlMs,
      });
      const aliceToken = `Bearer ${(await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken}`;
      const srv = await startTestServer({
        cfg: timeoutCfg,
        noteRepository: repo,
        tokenManager,
      });

      const lockClient = await prisma.pool.connect();
      try {
        await lockClient.query('BEGIN');
        await lockClient.query('SELECT id FROM notes WHERE id = $1::uuid FOR UPDATE', [created.id]);

        const timedOutPatch = await fetch(`${srv.baseUrl}/api/v1/notes/${created.id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: aliceToken,
            'If-Match': '"2"',
          },
          body: JSON.stringify({ title: 'Should Be Canceled By Postgres' }),
        });
        expect(timedOutPatch.status).toBe(503);
        expect(timedOutPatch.headers.get('content-type')).toContain('application/problem+json');

        // Give cancellation a brief moment, then release the row lock and confirm no commit happened.
        await Bun.sleep(60);
        await lockClient.query('ROLLBACK');
        await Bun.sleep(60);

        const afterTimeout = await svc.get({ ownerId: alice, id: created.id });
        expect(afterTimeout.version).toBe(2);
        expect(afterTimeout.title).toBe('PostgreSQL Updated');
      } finally {
        await lockClient.query('ROLLBACK').catch(() => {});
        lockClient.release();
        await srv.close();
      }

      // 4. Cursor pagination and delete.
      const created2 = await svc.create({
        ownerId: alice,
        title: 'PostgreSQL Cursor Page 2',
        body: 'Keyset pagination verified with Prisma',
      });

      const page1 = await svc.list({ ownerId: alice, limit: 1 });
      expect(page1.items).toHaveLength(1);
      expect(page1.has_more).toBe(true);
      expect(page1.next_cursor).toBeTruthy();

      const page2 = await svc.list({
        ownerId: alice,
        limit: 1,
        rawCursor: page1.next_cursor,
      });
      expect(page2.items).toHaveLength(1);
      expect(page2.items[0]?.id).not.toBe(page1.items[0]?.id);

      await svc.delete({ ownerId: alice, id: created.id });
      await svc.delete({ ownerId: alice, id: created2.id });

      await expect(svc.get({ ownerId: alice, id: created.id })).rejects.toBeInstanceOf(
        NoteNotFoundError,
      );

      // 5. Microsecond-precision keyset cursor pagination (same millisecond, distinct microseconds):
      //    Must advance cleanly with limit=1 without repeating the first row or looping infinitely.
      const microOwner = parseOwnerId('micro-owner');
      const microId1 = parseNoteId('11111111-1111-4111-8111-111111111111');
      const microId2 = parseNoteId('22222222-2222-4222-8222-222222222222');
      await prisma.pool.query(
        `INSERT INTO notes (id, owner_id, title, body, version, created_at, updated_at)
         VALUES
           ($1::uuid, 'micro-owner', 'Micro 1', '', 1, '2026-12-17T10:00:00.123456Z'::timestamptz, '2026-12-17T10:00:00.123456Z'::timestamptz),
           ($2::uuid, 'micro-owner', 'Micro 2', '', 1, '2026-12-17T10:00:00.123789Z'::timestamptz, '2026-12-17T10:00:00.123789Z'::timestamptz)`,
        [microId1, microId2],
      );
      try {
        const mp1 = await svc.list({ ownerId: microOwner, limit: 1 });
        expect(mp1.items).toHaveLength(1);
        expect(mp1.items[0]?.id).toBe(microId1);
        expect(mp1.has_more).toBe(true);

        const mp2 = await svc.list({
          ownerId: microOwner,
          limit: 1,
          rawCursor: mp1.next_cursor,
        });
        expect(mp2.items).toHaveLength(1);
        expect(mp2.items[0]?.id).toBe(microId2);
        expect(mp2.has_more).toBe(false);
      } finally {
        await prisma.pool.query(`DELETE FROM notes WHERE owner_id = 'micro-owner'`);
      }
    } finally {
      await prisma.disconnect();
    }
  });
});
