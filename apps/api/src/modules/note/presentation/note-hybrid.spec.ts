import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';

import { z } from 'zod';

import { LocalTokenManager } from '../../../platform/auth/local-token-manager';
import { runMigrations } from '../../../platform/database/migrator';
import { PrismaService } from '../../../platform/database/prisma.service';
import { PrismaIdempotencyStore } from '../../../platform/idempotency/prisma-idempotency.store';
import { createSilentLogger } from '../../../platform/logger/logger';
import {
  createTestConfig,
  getBoundPort,
  parseJsonResponse,
  startTestServer,
} from '../../../test/http-test-helper';
import { InProcessNoteExporter } from '../domain/note-export.port';
import { parseNoteImportJobId } from '../domain/note-import.model';
import { MemoryNoteImportRepository } from '../domain/note-import.repository';
import { parseOwnerId } from '../domain/note.model';
import { MemoryNoteRepository } from '../domain/note.repository';
import {
  GO_ENGINE_INTERNAL_SECRET_HEADER,
  GO_ENGINE_REQUEST_ID_HEADER,
  GoEngineNoteExporter,
  GoEngineWakeNotifier,
} from '../infrastructure/go-engine-note-exporter';
import { PrismaNoteImportRepository } from '../infrastructure/prisma-note-import.repository';
import { PrismaNoteRepository } from '../infrastructure/prisma-note.repository';

import {
  cursorNotePageResponseSchema,
  noteImportJobResponseSchema,
  noteResponseSchema,
} from './note.dto';

const problemSchema = z.object({
  title: z.string(),
  status: z.number(),
  detail: z.string(),
});

async function allocateFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('failed to allocate free TCP port')));
        return;
      }
      const { port } = addr;
      srv.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
          return;
        }
        resolve(port);
      });
    });
  });
}

async function waitForHealthz(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.ok) {
        return;
      }
    } catch {
      // retry until bound
    }
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for go-engine healthz at ${url}`);
}

describe('Hybrid NestJS + Go Engine patterns (export.csv & async imports)', () => {
  test('standalone TypeScript fallback streams RFC 4180 CSV with BOLA isolation and async import outbox', async () => {
    const cfg = createTestConfig();
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    const aliceToken = (await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken;
    const bobToken = (await tokenManager.issue({ userId: 'bob', role: 'member' })).accessToken;

    const importRepo = new MemoryNoteImportRepository();
    const srv = await startTestServer({ cfg, tokenManager, noteImportRepository: importRepo });
    try {
      // Unauthenticated access rejected with 401.
      const unauthExport = await fetch(`${srv.baseUrl}/api/v1/notes/export.csv`);
      expect(unauthExport.status).toBe(401);

      // Create notes with commas, double quotes, and newlines for Alice & Bob.
      const createAlice = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Hello, "Hybrid" C3',
          body: 'Line 1\nLine 2',
        }),
      });
      expect(createAlice.status).toBe(201);
      const aliceNote = await parseJsonResponse(createAlice, noteResponseSchema);

      const createBob = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bobToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Bob Secret Note', body: 'Private' }),
      });
      expect(createBob.status).toBe(201);

      // Export Alice's CSV via standalone TS fallback.
      const exportRes = await fetch(`${srv.baseUrl}/api/v1/notes/export.csv`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers.get('x-export-engine')).toBe('ts');
      expect(exportRes.headers.get('content-type')).toContain('text/csv');
      expect(exportRes.headers.get('content-disposition')).toBe('attachment; filename="notes.csv"');

      const csvText = await exportRes.text();
      expect(csvText).toContain('id,owner_id,title,body,version,created_at,updated_at\n');
      expect(csvText).toContain(aliceNote.id);
      expect(csvText).toContain('"Hello, ""Hybrid"" C3"');
      expect(csvText).toContain('"Line 1\nLine 2"');
      expect(csvText).not.toContain('Bob Secret Note');

      // HEAD returns headers without body.
      const headRes = await fetch(`${srv.baseUrl}/api/v1/notes/export.csv`, {
        method: 'HEAD',
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get('x-export-engine')).toBe('ts');
      expect(await headRes.text()).toBe('');

      // Async bulk import enqueue -> 202 Accepted + Location + Idempotency-Key replay.
      const idemKey = `import-${randomUUID()}`;
      const importBody = JSON.stringify({
        items: [
          { title: '  Batch 1  ', body: '  First  ' },
          { title: 'Batch 2', body: '\nSecond\t' },
        ],
      });
      const enqueueRes = await fetch(`${srv.baseUrl}/api/v1/notes/imports`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: importBody,
      });
      expect(enqueueRes.status).toBe(202);
      const job = await parseJsonResponse(enqueueRes, noteImportJobResponseSchema);
      expect(job.status).toBe('pending');
      expect(job.total_items).toBe(2);
      expect(job.imported_count).toBe(0);
      expect(enqueueRes.headers.get('location')).toBe(`/api/v1/notes/imports/${job.id}`);
      expect(importRepo.getStoredItems(parseNoteImportJobId(job.id))).toEqual([
        { title: 'Batch 1', body: 'First' },
        { title: 'Batch 2', body: 'Second' },
      ]);

      // Replaying with the same Idempotency-Key returns cached 202 + Location + Idempotency-Replayed.
      const replayRes = await fetch(`${srv.baseUrl}/api/v1/notes/imports`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: importBody,
      });
      expect(replayRes.status).toBe(202);
      expect(replayRes.headers.get('idempotency-replayed')).toBe('true');
      expect(replayRes.headers.get('location')).toBe(`/api/v1/notes/imports/${job.id}`);
      const replayedJob = await parseJsonResponse(replayRes, noteImportJobResponseSchema);
      expect(replayedJob.id).toBe(job.id);

      // Owner can poll status; another user receives 404 (BOLA isolation).
      const alicePoll = await fetch(`${srv.baseUrl}/api/v1/notes/imports/${job.id}`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      expect(alicePoll.status).toBe(200);
      const polledJob = await parseJsonResponse(alicePoll, noteImportJobResponseSchema);
      expect(polledJob.id).toBe(job.id);

      const bobPoll = await fetch(`${srv.baseUrl}/api/v1/notes/imports/${job.id}`, {
        headers: { Authorization: `Bearer ${bobToken}` },
      });
      expect(bobPoll.status).toBe(404);

      // Empty batch fails Zod validation with 422 RFC 9457.
      const emptyBatchRes = await fetch(`${srv.baseUrl}/api/v1/notes/imports`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ items: [] }),
      });
      expect(emptyBatchRes.status).toBe(422);
    } finally {
      await srv.close();
    }
  });

  test('GoEngineNoteExporter forwards X-Internal-Secret & X-Request-Id and masks 502 failures', async () => {
    let observedSecret = '';
    let observedRequestId = '';
    let observedOwner = '';
    let wakeHits = 0;
    let failMode = false;

    const stubGoServer = createHttpServer((req, res) => {
      observedSecret = String(req.headers[GO_ENGINE_INTERNAL_SECRET_HEADER.toLowerCase()] ?? '');
      observedRequestId = String(req.headers[GO_ENGINE_REQUEST_ID_HEADER.toLowerCase()] ?? '');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (url.pathname === '/internal/imports/wake' && req.method === 'POST') {
        wakeHits += 1;
        res.statusCode = failMode ? 500 : 202;
        res.end();
        return;
      }

      if (url.pathname === '/internal/notes/export.csv') {
        observedOwner = url.searchParams.get('owner_id') ?? '';
        if (failMode) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/problem+json');
          res.end(JSON.stringify({ detail: 'secret-db-host-internal-error' }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.write('id,owner_id,title,body,version,created_at,updated_at\n');
        res.end(
          '550e8400-e29b-41d4-a716-446655440000,alice,From Go,Fast,1,2026-12-17T00:00:00Z,2026-12-17T00:00:00Z\n',
        );
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => stubGoServer.listen(0, '127.0.0.1', resolve));
    const stubPort = getBoundPort(stubGoServer);
    const stubUrl = `http://127.0.0.1:${stubPort}`;

    const cfg = createTestConfig();
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    const token = (await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken;

    const exporter = new GoEngineNoteExporter({
      baseUrl: stubUrl,
      internalSecret: 'shared-internal-secret-test',
      timeoutMs: 5_000,
    });
    const wakeNotifier = new GoEngineWakeNotifier({
      baseUrl: stubUrl,
      internalSecret: 'shared-internal-secret-test',
      timeoutMs: 2_000,
    });

    const srv = await startTestServer({
      cfg,
      tokenManager,
      noteRepository: new MemoryNoteRepository(),
      noteExporter: exporter,
      noteImportWakeNotifier: wakeNotifier,
    });

    try {
      // Sync export proxies stream from Go stub with X-Export-Engine: go + forwarded headers.
      const exportRes = await fetch(`${srv.baseUrl}/api/v1/notes/export.csv`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Request-Id': 'trace-go-hybrid-42',
        },
      });
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers.get('x-export-engine')).toBe('go');
      expect(await exportRes.text()).toContain('From Go,Fast');
      expect(observedSecret).toBe('shared-internal-secret-test');
      expect(observedRequestId).toBe('trace-go-hybrid-42');
      expect(observedOwner).toBe('alice');

      // Async import triggers best-effort wake nudge.
      const importRes = await fetch(`${srv.baseUrl}/api/v1/notes/imports`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ items: [{ title: 'Wake Test', body: '' }] }),
      });
      expect(importRes.status).toBe(202);
      await Bun.sleep(50);
      expect(wakeHits).toBe(1);

      // Upstream 500 maps to masked 502 Bad Gateway RFC 9457 (never leaks upstream body).
      failMode = true;
      const failExportRes = await fetch(`${srv.baseUrl}/api/v1/notes/export.csv`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(failExportRes.status).toBe(502);
      expect(failExportRes.headers.get('content-type')).toContain('application/problem+json');
      const problem = await parseJsonResponse(failExportRes, problemSchema);
      expect(problem.status).toBe(502);
      expect(problem.detail).toBe('internal server error');

      // Best-effort wake failure never breaks 202 Accepted enqueue.
      const resilientImportRes = await fetch(`${srv.baseUrl}/api/v1/notes/imports`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ items: [{ title: 'Still Queued', body: '' }] }),
      });
      expect(resilientImportRes.status).toBe(202);
    } finally {
      await srv.close();
      await new Promise<void>((resolve) => stubGoServer.close(() => resolve()));
    }
  });

  test('LIVE End-to-End Hybrid NestJS (Bun+Prisma) <-> Go Engine binary <-> PostgreSQL 16', async () => {
    const testDbUrl = process.env['TEST_DATABASE_URL']?.trim();
    if (!testDbUrl) {
      return;
    }

    const log = createSilentLogger();
    const cfg = createTestConfig({ databaseUrl: testDbUrl, dbAutoMigrate: true });
    const prismaService = new PrismaService(cfg, log);
    await prismaService.connect();

    const tempDir = mkdtempSync(join(tmpdir(), 'c3-go-engine-'));
    const binaryPath = join(tempDir, 'c3-go-engine');
    let goProc: ReturnType<typeof Bun.spawn> | undefined;
    const owner = `hybrid-e2e-${randomUUID()}`;

    try {
      await runMigrations({
        pool: prismaService.pool,
        migrationsDir: resolvePath(process.cwd(), 'prisma', 'migrations'),
        log,
      });

      // Compile the real go-engine binary so this test exercises the actual Go runtime.
      const buildProc = Bun.spawnSync(['go', 'build', '-o', binaryPath, './cmd/engine'], {
        cwd: resolvePath(process.cwd(), '..', 'go-engine'),
        stderr: 'pipe',
        stdout: 'pipe',
      });
      if (buildProc.exitCode !== 0) {
        throw new Error(`failed to build go-engine: ${buildProc.stderr.toString()}`);
      }

      const goPort = await allocateFreePort();
      const goUrl = `http://127.0.0.1:${goPort}`;
      const sharedSecret = 'e2e-hybrid-shared-secret-32-bytes';

      goProc = Bun.spawn([binaryPath], {
        env: {
          ...process.env,
          APP_ENV: 'development',
          ADDR: `127.0.0.1:${goPort}`,
          PORT: '',
          DATABASE_URL: testDbUrl,
          GO_ENGINE_INTERNAL_SECRET: sharedSecret,
          WORKER_CONCURRENCY: '2',
          WORKER_POLL_INTERVAL: '50ms',
        },
        stdout: 'ignore',
        stderr: 'pipe',
      });

      await waitForHealthz(goUrl);

      const tokenManager = new LocalTokenManager({
        secret: cfg.jwtSecret,
        issuer: cfg.jwtIssuer,
        ttlMs: cfg.jwtTtlMs,
      });
      const token = (await tokenManager.issue({ userId: owner, role: 'member' })).accessToken;

      const noteRepository = new PrismaNoteRepository(prismaService);
      const importRepository = new PrismaNoteImportRepository(prismaService);
      const idempotencyStore = new PrismaIdempotencyStore(prismaService);
      const goExporter = new GoEngineNoteExporter({
        baseUrl: goUrl,
        internalSecret: sharedSecret,
        timeoutMs: 10_000,
        log,
      });
      const wakeNotifier = new GoEngineWakeNotifier({
        baseUrl: goUrl,
        internalSecret: sharedSecret,
        timeoutMs: 2_000,
        log,
      });

      const srv = await startTestServer({
        cfg,
        log,
        tokenManager,
        noteRepository,
        noteExporter: goExporter,
        noteImportRepository: importRepository,
        noteImportWakeNotifier: wakeNotifier,
        idempotencyStore,
        prismaService,
      });

      try {
        // 1. Enqueue 25 notes (including leading/trailing title & body whitespace to verify
        //    trimming parity with NoteService.validateBody) via NestJS -> Postgres Outbox -> Go worker.
        const items = Array.from({ length: 25 }, (_, i) => ({
          title: `  Hybrid Note #${i + 1}, "Go+TS"  `,
          body: `  Row ${i + 1}\nCopied by pgx.CopyFrom  `,
        }));
        const idemKey = `hybrid-import-${randomUUID()}`;
        const enqueueRes = await fetch(`${srv.baseUrl}/api/v1/notes/imports`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idemKey,
          },
          body: JSON.stringify({ items }),
        });
        expect(enqueueRes.status).toBe(202);
        const queuedJob = await parseJsonResponse(enqueueRes, noteImportJobResponseSchema);
        expect(queuedJob.total_items).toBe(25);

        // 2. Poll NestJS GET /api/v1/notes/imports/:id until Go finishes pgx.CopyFrom.
        let completedJob = queuedJob;
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const pollRes = await fetch(`${srv.baseUrl}/api/v1/notes/imports/${queuedJob.id}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          expect(pollRes.status).toBe(200);
          completedJob = await parseJsonResponse(pollRes, noteImportJobResponseSchema);
          if (completedJob.status === 'completed' || completedJob.status === 'failed') {
            break;
          }
          await Bun.sleep(50);
        }

        expect(completedJob.status).toBe('completed');
        expect(completedJob.imported_count).toBe(25);
        expect(completedJob.started_at).not.toBeNull();
        expect(completedJob.completed_at).not.toBeNull();

        // 3. Verify NestJS PrismaNoteRepository reads all 25 notes written by Go.
        const listRes = await fetch(`${srv.baseUrl}/api/v1/notes?limit=50`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(listRes.status).toBe(200);
        const page = await parseJsonResponse(listRes, cursorNotePageResponseSchema);
        expect(page.items).toHaveLength(25);
        const note1 = page.items.find((n) => n.title === 'Hybrid Note #1, "Go+TS"');
        expect(note1?.body).toBe('Row 1\nCopied by pgx.CopyFrom');

        // 4. Stream CSV through NestJS -> live Go engine -> Postgres -> client,
        //    and assert BYTE-FOR-BYTE parity with InProcessNoteExporter (TS fallback)!
        const goCsvRes = await fetch(`${srv.baseUrl}/api/v1/notes/export.csv`, {
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Request-Id': 'e2e-csv-parity-1',
          },
        });
        expect(goCsvRes.status).toBe(200);
        expect(goCsvRes.headers.get('x-export-engine')).toBe('go');
        const goCsvText = await goCsvRes.text();

        const tsExporter = new InProcessNoteExporter(noteRepository);
        const tsStreamResult = await tsExporter.exportCsv({
          ownerId: parseOwnerId(owner),
          requestId: 'e2e-csv-parity-ts',
        });
        const tsCsvText = await new Response(tsStreamResult.stream).text();

        expect(goCsvText).toBe(tsCsvText);
        expect(goCsvText.split('\n').filter((line) => line.length > 0).length).toBeGreaterThan(25);
      } finally {
        await srv.close();
      }
    } finally {
      if (goProc) {
        goProc.kill('SIGTERM');
        await goProc.exited;
      }
      rmSync(tempDir, { recursive: true, force: true });
      await prismaService.pool.query('DELETE FROM notes WHERE owner_id = $1', [owner]);
      await prismaService.pool.query('DELETE FROM note_import_jobs WHERE owner_id = $1', [owner]);
      await prismaService.pool.query('DELETE FROM idempotency_keys WHERE principal_id = $1', [
        owner,
      ]);
      await prismaService.disconnect();
    }
  }, 30_000);
});
