import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { resolve as resolvePath } from 'node:path';

import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Module,
  Post,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Response } from 'express';
import { z } from 'zod';

import { AppModule } from '../../app.module';
import { type Note, parseOwnerId } from '../../modules/note/domain/note.model';
import {
  type CreateNoteRecordParams,
  MemoryNoteRepository,
} from '../../modules/note/domain/note.repository';
import {
  createTestConfig,
  getBoundPort,
  parseJsonResponse,
  startTestServer,
} from '../../test/http-test-helper';
import { LocalTokenManager } from '../auth/local-token-manager';
import { runMigrations } from '../database/migrator';
import { PrismaService } from '../database/prisma.service';
import { bootstrapHttpApp } from '../httpserver/http-setup';
import { createSilentLogger } from '../logger/logger';

import { IdempotencyInterceptor } from './idempotency.interceptor';
import {
  IDEMPOTENCY_HEADER_NAME,
  IDEMPOTENCY_REPLAYED_HEADER,
  IDEMPOTENCY_STATUS_COMPLETED,
  IDEMPOTENCY_STATUS_IN_PROGRESS,
  type IdempotencyKeyRef,
  MemoryIdempotencyStore,
  parseIdempotencyKey,
  parseIdempotencyPrincipalId,
} from './idempotency.types';
import { PrismaIdempotencyStore } from './prisma-idempotency.store';

const itemResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
});

function sendChunkedPost(options: {
  port: number;
  path: string;
  headers: Record<string, string>;
  body: string;
}): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: 'POST',
        headers: {
          ...options.headers,
          'Transfer-Encoding': 'chunked',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.write(options.body);
    req.end();
  });
}

describe('idempotency', () => {
  test('replays exact body + ETag, rejects payload mismatch (422), in-flight conflict (409), and oversized chunked body (413)', async () => {
    let calls = 0;
    let releaseSlow!: () => void;
    let notifySlowStarted!: () => void;
    const slowStarted = new Promise<void>((resolve) => {
      notifySlowStarted = resolve;
    });
    const slowBarrier = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });

    @UseInterceptors(IdempotencyInterceptor)
    @Controller('/items')
    class ItemsController {
      @Post()
      @HttpCode(HttpStatus.CREATED)
      create(
        @Body() body: { name: string },
        @Res({ passthrough: true }) res: Response,
      ): { id: string; name: string } {
        calls += 1;
        res.setHeader('ETag', '"1"');
        return { id: randomUUID(), name: body.name };
      }

      @Post('/slow')
      @HttpCode(HttpStatus.CREATED)
      async createSlow(
        @Body() body: { name: string },
        @Res({ passthrough: true }) res: Response,
      ): Promise<{ id: string; name: string }> {
        notifySlowStarted();
        await slowBarrier;
        res.setHeader('ETag', '"1"');
        return { id: 'slow-1', name: body.name };
      }
    }

    @Module({ controllers: [ItemsController] })
    class ItemsModule {}

    const cfg = createTestConfig({ bodyLimit: '1M' });
    const log = createSilentLogger();

    @Module({
      imports: [
        AppModule.forRoot({
          cfg,
          log,
          noteRepository: new MemoryNoteRepository(),
          idempotencyStore: new MemoryIdempotencyStore(),
        }),
        ItemsModule,
      ],
    })
    class IdemTestModule {}

    const app = await NestFactory.create(IdemTestModule, { bodyParser: false, logger: false });
    const handle = await bootstrapHttpApp({ app, cfg, log });
    const baseUrl = `http://127.0.0.1:${getBoundPort(await app.listen(0, '127.0.0.1'))}`;

    try {
      const key = 'k'.repeat(128); // Max-length 128-char key wrapped in RFC 9651 quotes -> 130 raw chars.

      // 1. First request creates item (calls = 1) and returns strong ETag.
      const r1 = await fetch(`${baseUrl}/items`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [IDEMPOTENCY_HEADER_NAME]: `"${key}"`,
        },
        body: JSON.stringify({ name: 'Order #1' }),
      });
      expect(r1.status).toBe(201);
      expect(r1.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();
      expect(r1.headers.get('etag')).toBe('"1"');
      expect(calls).toBe(1);
      const firstBody = await parseJsonResponse(r1, itemResponseSchema);

      // 2. Retried request replays exact ID AND preserves ETag without re-invoking handler.
      const r2 = await fetch(`${baseUrl}/items`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [IDEMPOTENCY_HEADER_NAME]: key,
        },
        body: JSON.stringify({ name: 'Order #1' }),
      });
      expect(r2.status).toBe(201);
      expect(r2.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
      expect(r2.headers.get('etag')).toBe('"1"');
      expect(calls).toBe(1);
      const secondBody = await parseJsonResponse(r2, itemResponseSchema);
      expect(secondBody.id).toBe(firstBody.id);

      // 3. Reusing the same key with a DIFFERENT payload -> 422 Unprocessable Entity.
      const r3 = await fetch(`${baseUrl}/items`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [IDEMPOTENCY_HEADER_NAME]: key,
        },
        body: JSON.stringify({ name: 'Order #2' }),
      });
      expect(r3.status).toBe(422);
      expect(r3.headers.get('content-type')).toContain('application/problem+json');
      expect(calls).toBe(1);

      // 4. Concurrent in-flight request with identical key + payload -> 409 Conflict.
      const inFlightKey = randomUUID();
      const slowPayload = JSON.stringify({ name: 'InFlight' });

      const firstInFlight = fetch(`${baseUrl}/items/slow`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [IDEMPOTENCY_HEADER_NAME]: inFlightKey,
        },
        body: slowPayload,
      });

      await slowStarted;

      const dupRes = await fetch(`${baseUrl}/items/slow`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [IDEMPOTENCY_HEADER_NAME]: inFlightKey,
        },
        body: slowPayload,
      });
      expect(dupRes.status).toBe(409);
      expect(dupRes.headers.get('content-type')).toContain('application/problem+json');

      releaseSlow();
      const slowDone = await firstInFlight;
      expect(slowDone.status).toBe(201);
    } finally {
      handle.dispose();
      await app.close();
    }

    // 5. Oversized streaming (chunked) body with Idempotency-Key -> 413 Payload Too Large (not 400).
    const tinyCfg = createTestConfig({ bodyLimit: '32B' });
    @Module({
      imports: [
        AppModule.forRoot({
          cfg: tinyCfg,
          log,
          noteRepository: new MemoryNoteRepository(),
          idempotencyStore: new MemoryIdempotencyStore(),
        }),
        ItemsModule,
      ],
    })
    class TinyIdemModule {}

    const tinyApp = await NestFactory.create(TinyIdemModule, { bodyParser: false, logger: false });
    const tinyHandle = await bootstrapHttpApp({ app: tinyApp, cfg: tinyCfg, log });
    const tinyPort = getBoundPort(await tinyApp.listen(0, '127.0.0.1'));

    try {
      const bigPayload = JSON.stringify({ name: 'x'.repeat(128) });
      const chunkedRes = await sendChunkedPost({
        port: tinyPort,
        path: '/items',
        headers: {
          'Content-Type': 'application/json',
          [IDEMPOTENCY_HEADER_NAME]: 'oversized-key-1',
        },
        body: bigPayload,
      });
      expect(chunkedRes.statusCode).toBe(413);

      // Chunked non-JSON (text/plain) oversized body must also be blocked with 413.
      const plainChunkedRes = await sendChunkedPost({
        port: tinyPort,
        path: '/items',
        headers: {
          'Content-Type': 'text/plain',
          [IDEMPOTENCY_HEADER_NAME]: 'oversized-plain-1',
        },
        body: 'x'.repeat(128),
      });
      expect(plainChunkedRes.statusCode).toBe(413);
    } finally {
      tinyHandle.dispose();
      await tinyApp.close();
    }

    // 6. Timed-out POST retains idempotency lock instead of releasing while handler is in flight.
    let timeoutCalls = 0;
    let releaseTimeoutOp!: () => void;
    const timeoutBarrier = new Promise<void>((resolve) => {
      releaseTimeoutOp = resolve;
    });

    @UseInterceptors(IdempotencyInterceptor)
    @Controller('/slow-timeout')
    class TimeoutItemsController {
      @Post()
      @HttpCode(HttpStatus.CREATED)
      async create(@Body() body: { name: string }): Promise<{ name: string }> {
        timeoutCalls += 1;
        await timeoutBarrier;
        return { name: body.name };
      }
    }

    @Module({ controllers: [TimeoutItemsController] })
    class TimeoutItemsModule {}

    const timeoutCfg = createTestConfig({ requestTimeoutMs: 40 });
    @Module({
      imports: [
        AppModule.forRoot({
          cfg: timeoutCfg,
          log,
          noteRepository: new MemoryNoteRepository(),
          idempotencyStore: new MemoryIdempotencyStore(),
        }),
        TimeoutItemsModule,
      ],
    })
    class TimeoutIdemModule {}

    const timeoutApp = await NestFactory.create(TimeoutIdemModule, {
      bodyParser: false,
      logger: false,
    });
    const timeoutHandle = await bootstrapHttpApp({ app: timeoutApp, cfg: timeoutCfg, log });
    const timeoutBaseUrl = `http://127.0.0.1:${getBoundPort(await timeoutApp.listen(0, '127.0.0.1'))}`;

    try {
      const timeoutKey = randomUUID();
      const body = JSON.stringify({ name: 'TimeoutOp' });
      const first = await fetch(`${timeoutBaseUrl}/slow-timeout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [IDEMPOTENCY_HEADER_NAME]: timeoutKey },
        body,
      });
      expect(first.status).toBe(503);

      // Retrying with the same key while the timed-out mutation is still in flight must return 409, not duplicate.
      const retry = await fetch(`${timeoutBaseUrl}/slow-timeout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [IDEMPOTENCY_HEADER_NAME]: timeoutKey },
        body,
      });
      expect(retry.status).toBe(409);
      expect(timeoutCalls).toBe(1);

      // Once the timed-out mutation finishes committing, the next retry replays 201 instead of staying stuck 409.
      releaseTimeoutOp();
      await Bun.sleep(25);
      const replayedAfterCommit = await fetch(`${timeoutBaseUrl}/slow-timeout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [IDEMPOTENCY_HEADER_NAME]: timeoutKey },
        body,
      });
      expect(replayedAfterCommit.status).toBe(201);
      expect(replayedAfterCommit.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
      expect(await replayedAfterCommit.json()).toEqual({ name: 'TimeoutOp' });
      expect(timeoutCalls).toBe(1);
    } finally {
      releaseTimeoutOp();
      timeoutHandle.dispose();
      await timeoutApp.close();
    }
  });

  test('client disconnect retains idempotency lock, aborts signal, and prevents duplicate mutations', async () => {
    let createCalls = 0;
    let observedAbort = false;
    let notifyEntered!: () => void;
    let releaseCreate!: () => void;
    let enteredPromise = new Promise<void>((resolve) => {
      notifyEntered = resolve;
    });
    let barrierPromise = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let abortOnDisconnect = false;

    class BarrierNoteRepository extends MemoryNoteRepository {
      override async create(params: CreateNoteRecordParams): Promise<void> {
        createCalls += 1;
        if (createCalls === 1 && !abortOnDisconnect) {
          notifyEntered();
          if (params.signal) {
            params.signal.addEventListener(
              'abort',
              () => {
                observedAbort = true;
              },
              { once: true },
            );
          }
          await barrierPromise;
          // Simulate a mutation that had already committed right as the client disconnected.
          await super.create({ note: params.note });
          return;
        }
        if (abortOnDisconnect) {
          notifyEntered();
          if (params.signal) {
            params.signal.addEventListener(
              'abort',
              () => {
                observedAbort = true;
              },
              { once: true },
            );
          }
          await barrierPromise;
        }
        await super.create(params);
      }
    }

    const repo = new BarrierNoteRepository();
    const cfg = createTestConfig({
      jwtSecret: 'disconnect-idem-secret-32-bytes!!',
      jwtIssuer: 'c3-disconnect',
      requestTimeoutMs: 5_000,
    });
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    const aliceToken = (await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken;
    const srv = await startTestServer({ cfg, noteRepository: repo, tokenManager });

    try {
      // Case A: Client drops TCP socket mid-flight while mutation still commits ->
      //         signal aborts, concurrent retry gets 409 (NOT 201), after commit retry replays 201,
      //         and total stored notes === 1 (zero duplicates!).
      const disconnectKey = `disconnect-commit-${randomUUID()}`;
      const bodyStr = JSON.stringify({ title: 'Disconnect Once', body: 'No duplicates' });
      const rawReq =
        `POST /api/v1/notes HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${srv.port}\r\n` +
        `Authorization: Bearer ${aliceToken}\r\n` +
        `Content-Type: application/json\r\n` +
        `Idempotency-Key: ${disconnectKey}\r\n` +
        `Content-Length: ${Buffer.byteLength(bodyStr)}\r\n\r\n` +
        bodyStr;

      const sock = net.connect(srv.port, '127.0.0.1');
      sock.on('error', () => {});
      sock.write(rawReq);
      await enteredPromise;

      // Drop TCP connection mid-flight before mutation finishes.
      sock.destroy();
      await Bun.sleep(40);
      expect(observedAbort).toBe(true);

      // Retry while first mutation is STILL running MUST receive 409 Conflict (NOT duplicate 201).
      const inFlightRetry = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${aliceToken}`,
          [IDEMPOTENCY_HEADER_NAME]: disconnectKey,
        },
        body: bodyStr,
      });
      expect(inFlightRetry.status).toBe(409);
      expect(createCalls).toBe(1);

      // Release barrier so first mutation commits -> detached store.complete() persists 201.
      releaseCreate();
      await Bun.sleep(40);

      const replayedAfterDisconnect = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${aliceToken}`,
          [IDEMPOTENCY_HEADER_NAME]: disconnectKey,
        },
        body: bodyStr,
      });
      expect(replayedAfterDisconnect.status).toBe(201);
      expect(replayedAfterDisconnect.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBe('true');
      expect(createCalls).toBe(1);

      const storedAfterA: Note[] = await repo.list({
        query: { ownerId: parseOwnerId('alice'), fetchLimit: 20 },
      });
      expect(storedAfterA).toHaveLength(1);

      // Case B: Handler aborts/fails on disconnect -> lock released ONLY after failure, retry creates 1 row.
      abortOnDisconnect = true;
      observedAbort = false;
      enteredPromise = new Promise<void>((resolve) => {
        notifyEntered = resolve;
      });
      barrierPromise = new Promise<void>((resolve) => {
        releaseCreate = resolve;
      });

      const abortKey = `disconnect-abort-${randomUUID()}`;
      const bodyStrB = JSON.stringify({ title: 'Disconnect Aborted' });
      const rawReqB =
        `POST /api/v1/notes HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${srv.port}\r\n` +
        `Authorization: Bearer ${aliceToken}\r\n` +
        `Content-Type: application/json\r\n` +
        `Idempotency-Key: ${abortKey}\r\n` +
        `Content-Length: ${Buffer.byteLength(bodyStrB)}\r\n\r\n` +
        bodyStrB;

      const sockB = net.connect(srv.port, '127.0.0.1');
      sockB.on('error', () => {});
      sockB.write(rawReqB);
      await enteredPromise;

      sockB.destroy();
      await Bun.sleep(40);
      expect(observedAbort).toBe(true);

      releaseCreate();
      await Bun.sleep(40);

      abortOnDisconnect = false;
      const retryAfterAbort = await fetch(`${srv.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${aliceToken}`,
          [IDEMPOTENCY_HEADER_NAME]: abortKey,
        },
        body: bodyStrB,
      });
      expect(retryAfterAbort.status).toBe(201);
      expect(retryAfterAbort.headers.get(IDEMPOTENCY_REPLAYED_HEADER)).toBeNull();

      const storedAfterB = await repo.list({
        query: { ownerId: parseOwnerId('alice'), fetchLimit: 20 },
      });
      expect(storedAfterB).toHaveLength(2);
    } finally {
      releaseCreate();
      await srv.close();
    }
  });

  test('PrismaIdempotencyStore PostgreSQL integration (atomic claim, complete, replay, release, timeout cancellation, and strict corruption errors)', async () => {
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
      await runMigrations({
        pool: prisma.pool,
        migrationsDir: resolvePath(process.cwd(), 'prisma', 'migrations'),
      });

      const store = new PrismaIdempotencyStore(prisma);
      const ref: IdempotencyKeyRef = {
        principalId: parseIdempotencyPrincipalId('demo'),
        key: parseIdempotencyKey(`pg-idem-${randomUUID()}`),
      };
      const rec = {
        ...ref,
        method: 'POST',
        path: '/api/v1/notes',
        requestHash: 'abc123',
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      };

      const res1 = await store.claim(rec);
      expect(res1.acquired).toBe(true);

      const res2 = await store.claim(rec);
      expect(res2.acquired).toBe(false);
      if (!res2.acquired) {
        expect(res2.existing.status).toBe(IDEMPOTENCY_STATUS_IN_PROGRESS);
      }

      await store.complete({
        ref,
        response: {
          statusCode: 201,
          body: Buffer.from('{"id":"1"}', 'utf8'),
          contentType: 'application/json',
          headers: { ETag: '"1"' },
        },
      });

      const res3 = await store.claim(rec);
      expect(res3.acquired).toBe(false);
      if (!res3.acquired) {
        expect(res3.existing.status).toBe(IDEMPOTENCY_STATUS_COMPLETED);
        expect(res3.existing.responseCode).toBe(201);
        expect(res3.existing.responseBody.toString('utf8')).toBe('{"id":"1"}');
        expect(res3.existing.responseHeaders['ETag']).toBe('"1"');
      }

      await store.release(ref);

      // 2. Corrupted database status or response_headers must throw explicitly (never silently coerce).
      const corruptKey = parseIdempotencyKey(`pg-corrupt-${randomUUID()}`);
      const corruptRef: IdempotencyKeyRef = {
        principalId: parseIdempotencyPrincipalId('demo'),
        key: corruptKey,
      };
      await prisma.pool.query(
        `INSERT INTO idempotency_keys (principal_id, key, method, path, request_hash, status, response_headers, expires_at)
         VALUES ($1, $2, 'POST', '/api/v1/notes', 'hash', 'invalid_status', '{}'::jsonb, NOW() + INTERVAL '1 hour')`,
        [corruptRef.principalId, corruptRef.key],
      );
      try {
        await expect(
          store.claim({
            ...corruptRef,
            method: 'POST',
            path: '/api/v1/notes',
            requestHash: 'hash',
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          }),
        ).rejects.toThrow('corrupted idempotency status');

        await prisma.pool.query(
          `UPDATE idempotency_keys SET status = 'completed', response_headers = '{"bad": 123}'::jsonb
           WHERE principal_id = $1 AND key = $2`,
          [corruptRef.principalId, corruptRef.key],
        );
        await expect(
          store.claim({
            ...corruptRef,
            method: 'POST',
            path: '/api/v1/notes',
            requestHash: 'hash',
            expiresAt: new Date(Date.now() + 60 * 60 * 1000),
          }),
        ).rejects.toThrow('corrupted idempotency response_headers');
      } finally {
        await store.release(corruptRef);
      }

      // 3. REQUEST_TIMEOUT cancels blocked PostgreSQL idempotency claim() via statement_timeout + pg_cancel_backend.
      const lockedKey = parseIdempotencyKey(`pg-locked-${randomUUID()}`);
      const lockedRef: IdempotencyKeyRef = {
        principalId: parseIdempotencyPrincipalId('demo'),
        key: lockedKey,
      };
      await prisma.pool.query(
        `INSERT INTO idempotency_keys (principal_id, key, method, path, request_hash, status, expires_at)
         VALUES ($1, $2, 'POST', '/api/v1/notes', 'locked-hash', 'in_progress', NOW() - INTERVAL '1 minute')`,
        [lockedRef.principalId, lockedRef.key],
      );
      const lockClient = await prisma.pool.connect();
      try {
        await lockClient.query('BEGIN');
        await lockClient.query(
          `SELECT key FROM idempotency_keys WHERE principal_id = $1 AND key = $2 FOR UPDATE`,
          [lockedRef.principalId, lockedRef.key],
        );

        const controller = new AbortController();
        const cancelTimer = setTimeout(() => controller.abort(new Error('timeout')), 100);
        try {
          const startedAt = Date.now();
          await expect(
            store.claim({
              ...lockedRef,
              method: 'POST',
              path: '/api/v1/notes',
              requestHash: 'locked-hash',
              expiresAt: new Date(Date.now() + 60 * 60 * 1000),
              signal: controller.signal,
              timeoutMs: 120,
            }),
          ).rejects.toThrow('canceled');
          expect(Date.now() - startedAt).toBeLessThan(1_000);
        } finally {
          clearTimeout(cancelTimer);
        }
      } finally {
        await lockClient.query('ROLLBACK').catch(() => {});
        lockClient.release();
        await store.release(lockedRef).catch(() => {});
      }
    } finally {
      await prisma.disconnect();
    }
  });
});
