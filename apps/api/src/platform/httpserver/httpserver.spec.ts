import { describe, expect, test } from 'bun:test';
import net from 'node:net';

import { Controller, Get, HttpException, HttpStatus, Module, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Response } from 'express';
import { z } from 'zod';

import { AppModule } from '../../app.module';
import { MemoryNoteRepository } from '../../modules/note/domain/note.repository';
import {
  createTestConfig,
  getBoundPort,
  parseJsonResponse,
  startTestServer,
} from '../../test/http-test-helper';
import { RequireBearerAuth } from '../auth/bearer-auth.guard';
import { LocalTokenManager } from '../auth/local-token-manager';
import { MemoryIdempotencyStore } from '../idempotency/idempotency.types';
import { createSilentLogger } from '../logger/logger';

import { assertHttpServer, bootstrapHttpApp } from './http-setup';
import { internalServerProblem } from './problem-details';
import { extractRealIp, isRequestSecure, type ProxyAwareRequest } from './proxy';
import { RAPIDOC_SCRIPT_INTEGRITY, RAPIDOC_SCRIPT_URL } from './rapidoc';

const openApiSummarySchema = z.object({
  openapi: z.string(),
  paths: z.record(z.string(), z.unknown()),
});

@Controller()
class ProbeController {
  @Get('/boom')
  boom(): never {
    throw internalServerProblem(createSilentLogger(), new Error('secret db connection string'));
  }

  @Get('/crash')
  crash(): never {
    throw new Error('unexpected crash');
  }

  @Get('/http-500')
  http500(): never {
    throw new HttpException('raw sql secret leak', HttpStatus.INTERNAL_SERVER_ERROR);
  }

  @Get('/stalled-stream')
  stalledStream(@Res() res: Response): void {
    res.status(HttpStatus.OK);
    res.setHeader('Content-Type', 'text/plain');
    res.flushHeaders();
    res.write('partial-chunk-');
    // Intentionally never calls res.end() to verify WRITE_TIMEOUT aborts slow-drain responses.
  }

  @Get('/slow-get')
  async slowGet(): Promise<{ ok: boolean }> {
    await Bun.sleep(120);
    return { ok: true };
  }

  @Get('/api/v1/ping')
  @RequireBearerAuth()
  ping(): { pong: boolean } {
    return { pong: true };
  }
}

@Module({
  controllers: [ProbeController],
})
class ProbeModule {}

describe('httpserver', () => {
  test('lets a browser send its trace to the API', async () => {
    const server = await startTestServer({
      cfg: createTestConfig({ corsAllowOrigins: ['https://app.example.com'] }),
    });
    try {
      const preflight = await fetch(`${server.baseUrl}/api/v1/notes`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://app.example.com',
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'authorization,baggage,sentry-trace,x-request-id',
        },
      });
      const allowed = (preflight.headers.get('access-control-allow-headers') ?? '')
        .toLowerCase()
        .split(', ');
      expect(allowed).toContain('sentry-trace');
      expect(allowed).toContain('baggage');
    } finally {
      await server.close();
    }
  });

  test('serves RapiDoc UI (1-click TRY + persist-auth) at /docs, OpenAPI 3.1 JSON & YAML, masks 500s, handles 422 & CORS', async () => {
    const cfg = createTestConfig({
      corsAllowOrigins: ['https://app.example.com'],
    });
    const log = createSilentLogger();

    @Module({
      imports: [
        AppModule.forRoot({
          cfg,
          log,
          noteRepository: new MemoryNoteRepository(),
          idempotencyStore: new MemoryIdempotencyStore(),
        }),
        ProbeModule,
      ],
    })
    class TestServerModule {}

    const app = await NestFactory.create(TestServerModule, {
      bodyParser: false,
      logger: false,
    });
    const handle = await bootstrapHttpApp({ app, cfg, log });
    const port = getBoundPort(await app.listen(0, '127.0.0.1'));
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Serves RapiDoc UI (1-click inline TRY + persistent Bearer auth) at /docs.
      const docsRes = await fetch(`${baseUrl}/docs`);
      expect(docsRes.status).toBe(200);
      expect(docsRes.headers.get('content-type')).toContain('text/html');
      const docsHtml = await docsRes.text();
      expect(docsHtml).toContain('<rapi-doc');
      expect(docsHtml).toContain(`src="${RAPIDOC_SCRIPT_URL}"`);
      expect(docsHtml).toContain(`integrity="${RAPIDOC_SCRIPT_INTEGRITY}"`);
      expect(docsHtml).toContain('spec-url="/openapi.json"');
      expect(docsHtml).toContain('color-scheme="dark"');
      expect(docsHtml).toContain('persist-auth="true"');
      expect(docsHtml).toContain('allow-try="true"');
      expect(docsHtml).toContain('window.location.origin');
      expect(docsHtml).toContain("setAttribute('server-url'");
      expect(docsHtml).toContain("setAttribute('default-api-server'");
      expect(docsHtml).not.toContain('swagger-ui');

      const docsHeadRes = await fetch(`${baseUrl}/docs`, { method: 'HEAD' });
      expect(docsHeadRes.status).toBe(200);
      expect(await docsHeadRes.text()).toBe('');

      // 2. Serves OpenAPI 3.1.0 JSON at /openapi.json and YAML at /openapi.yaml.
      const specRes = await fetch(`${baseUrl}/openapi.json`);
      expect(specRes.status).toBe(200);
      const spec = await parseJsonResponse(specRes, openApiSummarySchema);
      expect(spec.openapi).toBe('3.1.0');
      expect(spec.paths).toHaveProperty('/healthz');
      expect(spec.paths).toHaveProperty('/api/v1/notes');

      const yamlRes = await fetch(`${baseUrl}/openapi.yaml`);
      expect(yamlRes.status).toBe(200);
      const yamlText = await yamlRes.text();
      expect(yamlText).toContain('openapi: 3.1.0');

      // 3. Validates input via Zod schema and returns 422 RFC 9457 Problem Details + X-Request-Id.
      const badLoginRes = await fetch(`${baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: '' }),
      });
      expect(badLoginRes.status).toBe(422);
      expect(badLoginRes.headers.get('x-request-id')).toBeTruthy();
      expect(badLoginRes.headers.get('content-type')).toContain('application/problem+json');

      // 4. Masks internal 500 error details from clients.
      const boomRes = await fetch(`${baseUrl}/boom`);
      expect(boomRes.status).toBe(500);
      expect(boomRes.headers.get('content-type')).toContain('application/problem+json');
      expect(await boomRes.text()).not.toContain('secret db connection string');

      // 5. Recovers unexpected throws safely as 500 Problem Details.
      const crashRes = await fetch(`${baseUrl}/crash`);
      expect(crashRes.status).toBe(500);
      expect(await crashRes.text()).not.toContain('unexpected crash');

      // 6. Masks 5xx HttpException messages from clients.
      const http500Res = await fetch(`${baseUrl}/http-500`);
      expect(http500Res.status).toBe(500);
      expect(await http500Res.text()).not.toContain('raw sql secret leak');

      // 7. Handles CORS preflight with 204 and exact origin.
      const corsRes = await fetch(`${baseUrl}/healthz`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://app.example.com' },
      });
      expect(corsRes.status).toBe(204);
      expect(corsRes.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
      expect(corsRes.headers.get('access-control-allow-credentials')).toBe('true');

      // 8. Emits security headers.
      const healthRes = await fetch(`${baseUrl}/healthz`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(healthRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');

      // 9. HEAD error responses emit RFC 9457 Content-Type: application/problem+json with empty body.
      const head404Res = await fetch(`${baseUrl}/nonexistent`, { method: 'HEAD' });
      expect(head404Res.status).toBe(404);
      expect(head404Res.headers.get('content-type')).toContain('application/problem+json');
      expect(await head404Res.text()).toBe('');

      const head401Res = await fetch(`${baseUrl}/api/v1/notes`, { method: 'HEAD' });
      expect(head401Res.status).toBe(401);
      expect(head401Res.headers.get('content-type')).toContain('application/problem+json');
      expect(head401Res.headers.get('www-authenticate')).toContain('Bearer');
      expect(await head401Res.text()).toBe('');
    } finally {
      handle.dispose();
      await app.close();
    }
  });

  test('enforces wall-clock WRITE_TIMEOUT on stalled responses after headers flush', async () => {
    const cfg = createTestConfig({
      writeTimeoutMs: 60,
      requestTimeoutMs: 5_000,
    });
    const log = createSilentLogger();

    @Module({
      imports: [
        AppModule.forRoot({
          cfg,
          log,
          noteRepository: new MemoryNoteRepository(),
          idempotencyStore: new MemoryIdempotencyStore(),
        }),
        ProbeModule,
      ],
    })
    class WriteTimeoutTestModule {}

    const app = await NestFactory.create(WriteTimeoutTestModule, {
      bodyParser: false,
      logger: false,
    });
    const handle = await bootstrapHttpApp({ app, cfg, log });
    const port = getBoundPort(await app.listen(0, '127.0.0.1'));
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const startedAt = Date.now();
      let failed = false;
      try {
        const res = await fetch(`${baseUrl}/stalled-stream`);
        await res.text();
      } catch {
        failed = true;
      }
      const elapsedMs = Date.now() - startedAt;
      expect(failed).toBe(true);
      expect(elapsedMs).toBeLessThan(1_000);
    } finally {
      handle.dispose();
      await app.close();
    }
  });

  test('enforces READ_TIMEOUT (incomplete headers & body) and IDLE_TIMEOUT over raw TCP on Bun', async () => {
    const cfg = createTestConfig({
      readTimeoutMs: 60,
      idleTimeoutMs: 60,
      writeTimeoutMs: 5_000,
      requestTimeoutMs: 5_000,
    });
    const log = createSilentLogger();

    @Module({
      imports: [
        AppModule.forRoot({
          cfg,
          log,
          noteRepository: new MemoryNoteRepository(),
          idempotencyStore: new MemoryIdempotencyStore(),
        }),
        ProbeModule,
      ],
    })
    class ReadIdleTimeoutTestModule {}

    const app = await NestFactory.create(ReadIdleTimeoutTestModule, {
      bodyParser: false,
      logger: false,
    });
    const handle = await bootstrapHttpApp({ app, cfg, log });
    const port = getBoundPort(await app.listen(0, '127.0.0.1'));

    try {
      // 1. Incomplete headers must be closed by READ_TIMEOUT (~60ms, well under 500ms).
      const incompleteHeadersMs = await new Promise<number>((resolve, reject) => {
        const started = Date.now();
        const socket = net.connect(port, '127.0.0.1');
        socket.on('error', () => {});
        socket.resume();
        socket.write('GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\n');
        const guard = setTimeout(() => {
          socket.destroy();
          reject(new Error('incomplete headers were not closed by READ_TIMEOUT'));
        }, 400);
        socket.once('close', () => {
          clearTimeout(guard);
          resolve(Date.now() - started);
        });
      });
      expect(incompleteHeadersMs).toBeLessThan(350);

      // 2. Incomplete body must be closed by READ_TIMEOUT before reaching validation.
      const incompleteBodyMs = await new Promise<number>((resolve, reject) => {
        const started = Date.now();
        const socket = net.connect(port, '127.0.0.1');
        socket.on('error', () => {});
        socket.resume();
        socket.write(
          'POST /api/v1/auth/token HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{"u":',
        );
        const guard = setTimeout(() => {
          socket.destroy();
          reject(new Error('incomplete body was not closed by READ_TIMEOUT'));
        }, 400);
        socket.once('close', () => {
          clearTimeout(guard);
          resolve(Date.now() - started);
        });
      });
      expect(incompleteBodyMs).toBeLessThan(350);

      // 3. Keep-alive idle socket must be closed by IDLE_TIMEOUT after response finishes.
      const idleClosedMs = await new Promise<number>((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1');
        let responseAt = 0;
        socket.on('error', () => {});
        socket.write('GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n');
        socket.on('data', () => {
          if (responseAt === 0) {
            responseAt = Date.now();
          }
        });
        const guard = setTimeout(() => {
          socket.destroy();
          reject(new Error('idle keep-alive connection was not closed by IDLE_TIMEOUT'));
        }, 400);
        socket.once('close', () => {
          clearTimeout(guard);
          resolve(responseAt > 0 ? Date.now() - responseAt : 999);
        });
      });
      expect(idleClosedMs).toBeLessThan(350);

      // 4. Slow GET handler (120ms > readTimeoutMs 60ms) must still complete cleanly because
      //    READ_TIMEOUT bounds reading headers/body, not handler execution.
      const slowGetRes = await fetch(`http://127.0.0.1:${port}/slow-get`);
      expect(slowGetRes.status).toBe(200);
      expect(await slowGetRes.json()).toEqual({ ok: true });
    } finally {
      handle.dispose();
      await app.close();
    }

    // 5. Reused keep-alive socket with long IDLE_TIMEOUT (5s) or IDLE_TIMEOUT=0 must still
    //    close partial headers on the 2nd request near READ_TIMEOUT (60ms), while idle
    //    keep-alive sockets stay alive until IDLE_TIMEOUT when no partial headers are sent.
    for (const idleTimeoutMs of [5_000, 0]) {
      const reuseSrv = await startTestServer({
        cfg: createTestConfig({
          readTimeoutMs: 60,
          idleTimeoutMs,
          writeTimeoutMs: 5_000,
          requestTimeoutMs: 5_000,
        }),
      });
      try {
        const partialSecondMs = await new Promise<number>((resolve, reject) => {
          const socket = net.connect(reuseSrv.port, '127.0.0.1');
          let sentSecondAt = 0;
          socket.on('error', () => {});
          socket.write(
            'GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n',
          );
          socket.on('data', () => {
            if (sentSecondAt === 0) {
              setTimeout(() => {
                sentSecondAt = Date.now();
                socket.write('GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\n');
              }, 15);
            }
          });
          const guard = setTimeout(() => {
            socket.destroy();
            reject(
              new Error(
                `partial 2nd keep-alive headers were not closed by READ_TIMEOUT (idle=${idleTimeoutMs})`,
              ),
            );
          }, 400);
          socket.once('close', () => {
            clearTimeout(guard);
            resolve(sentSecondAt > 0 ? Date.now() - sentSecondAt : 999);
          });
        });
        expect(partialSecondMs).toBeLessThan(350);

        if (idleTimeoutMs === 5_000) {
          // Verify keep-alive socket survives 150ms (> READ_TIMEOUT 60ms) while cleanly idle
          // and serves a prompt 2nd request with 200 OK.
          const secondOk = await new Promise<boolean>((resolve) => {
            const socket = net.connect(reuseSrv.port, '127.0.0.1');
            let phase = 0;
            let buf = '';
            socket.on('error', () => {});
            socket.write(
              'GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n',
            );
            socket.on('data', (chunk) => {
              buf += chunk.toString('utf8');
              if (phase === 0 && buf.includes('"status":"ok"')) {
                phase = 1;
                buf = '';
                setTimeout(() => {
                  socket.write(
                    'GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n',
                  );
                }, 150);
              } else if (phase === 1 && buf.includes('"status":"ok"')) {
                socket.destroy();
                resolve(true);
              }
            });
            socket.once('close', () => resolve(false));
          });
          expect(secondOk).toBe(true);
        }
      } finally {
        await reuseSrv.close();
      }
    }

    // 6. READ_TIMEOUT=0 & IDLE_TIMEOUT=0 preserve Go's unlimited read/header/idle semantics (all 0).
    const unlimitedSrv = await startTestServer({
      cfg: createTestConfig({
        readTimeoutMs: 0,
        idleTimeoutMs: 0,
        requestTimeoutMs: 0,
      }),
    });
    try {
      const httpServer = assertHttpServer(unlimitedSrv.app.getHttpServer());
      expect(httpServer.requestTimeout).toBe(0);
      expect(httpServer.headersTimeout).toBe(0);
      expect(httpServer.keepAliveTimeout).toBe(0);
    } finally {
      await unlimitedSrv.close();
    }
  });

  test('enforces IP-scoped auth rate limit, post-auth principal rate limit, and skips /healthz', async () => {
    const cfg = createTestConfig({
      rateLimitRps: 1,
      rateLimitBurst: 2,
      authRateLimitRps: 0.5,
      authRateLimitBurst: 1,
      jwtSecret: 'test-rate-limit-secret-32-bytes!!',
      jwtIssuer: 'c3-test',
    });
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    const log = createSilentLogger();

    @Module({
      imports: [
        AppModule.forRoot({
          cfg,
          log,
          noteRepository: new MemoryNoteRepository(),
          idempotencyStore: new MemoryIdempotencyStore(),
          tokenManager,
        }),
        ProbeModule,
      ],
    })
    class RateLimitTestModule {}

    const app = await NestFactory.create(RateLimitTestModule, {
      bodyParser: false,
      logger: false,
    });
    const handle = await bootstrapHttpApp({ app, cfg, log });
    const port = getBoundPort(await app.listen(0, '127.0.0.1'));
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Auth token endpoint keys strictly on IP: burst=1, 2nd request -> 429 even with forged Authorization header.
      const auth1 = await fetch(`${baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer forged-random-1',
        },
        body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
      });
      expect(auth1.status).toBe(200);

      const auth2 = await fetch(`${baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer forged-random-2',
        },
        body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
      });
      expect(auth2.status).toBe(429);
      expect(auth2.headers.get('retry-after')).toBeTruthy();
      expect(auth2.headers.get('content-type')).toContain('application/problem+json');

      // 2. Post-auth principal rate limiter keys on verified JWT user_id (burst=2 per user).
      const alice1 = await tokenManager.issue({ userId: 'alice', role: 'member' });
      const alice2 = await tokenManager.issue({ userId: 'alice', role: 'member' });
      const bob = await tokenManager.issue({ userId: 'bob', role: 'member' });

      for (let i = 0; i < 2; i++) {
        const r = await fetch(`${baseUrl}/api/v1/ping`, {
          headers: { Authorization: `Bearer ${alice1.accessToken}` },
        });
        expect(r.status).toBe(200);
        expect(r.headers.get('x-ratelimit-limit')).toBe('2');
      }

      // Second JWT for the SAME verified user ("alice") shares alice's bucket -> 429.
      const overRes = await fetch(`${baseUrl}/api/v1/ping`, {
        headers: { Authorization: `Bearer ${alice2.accessToken}` },
      });
      expect(overRes.status).toBe(429);
      expect(overRes.headers.get('retry-after')).toBeTruthy();
      expect(overRes.headers.get('content-type')).toContain('application/problem+json');

      // Distinct verified principal ("bob") on the SAME IP is NOT blocked by alice's bucket.
      const bobRes = await fetch(`${baseUrl}/api/v1/ping`, {
        headers: { Authorization: `Bearer ${bob.accessToken}` },
      });
      expect(bobRes.status).toBe(200);

      // 3. /healthz is skipped by rate limiting so liveness probes never get throttled.
      const healthRes = await fetch(`${baseUrl}/healthz`);
      expect(healthRes.status).toBe(200);
    } finally {
      handle.dispose();
      await app.close();
    }
  });

  test('auth rate limiter covers trailing-slash and case variants of /api/v1/auth/token', async () => {
    const cfg = createTestConfig({
      rateLimitRps: 0,
      authRateLimitRps: 0.5,
      authRateLimitBurst: 1,
    });
    const srv = await startTestServer({ cfg });
    try {
      const first = await fetch(`${srv.baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
      });
      expect(first.status).toBe(200);
      expect(first.headers.get('x-ratelimit-limit')).toBe('1');

      for (const variant of [
        '/api/v1/auth/token',
        '/api/v1/auth/token/',
        '/api/v1/auth/token///',
        '/API/V1/AUTH/TOKEN',
      ]) {
        const res = await fetch(`${srv.baseUrl}${variant}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
        });
        expect(res.status).toBe(429);
        expect(res.headers.get('x-ratelimit-limit')).toBe('1');
      }
    } finally {
      await srv.close();
    }
  });

  test('TRUST_PROXY_HEADERS resists leftmost XFF spoofing from RFC 6598 CGNAT proxy & emits production HSTS', async () => {
    // Unit-verify CGNAT rightmost untrusted IP resolution directly using narrow ProxyAwareRequest.
    const fakeReq1 = {
      socket: { remoteAddress: '100.64.0.10' },
      headers: {
        'x-forwarded-for': '1.2.3.4, 203.0.113.5',
        'x-forwarded-proto': 'https',
      },
      secure: false,
    } satisfies ProxyAwareRequest;
    const fakeReq2 = {
      socket: { remoteAddress: '100.64.0.10' },
      headers: {
        'x-forwarded-for': '5.6.7.8, 203.0.113.5',
        'x-forwarded-proto': 'https',
      },
      secure: false,
    } satisfies ProxyAwareRequest;

    expect(extractRealIp(fakeReq1, true)).toBe('203.0.113.5');
    expect(extractRealIp(fakeReq2, true)).toBe('203.0.113.5');
    expect(extractRealIp(fakeReq1, false)).toBe('100.64.0.10');
    expect(isRequestSecure(fakeReq1, true)).toBe(true);
    expect(isRequestSecure(fakeReq1, false)).toBe(false);

    // End-to-end HTTP test via loopback (127.0.0.1 is a trusted proxy hop) with production HSTS + XFF throttling.
    const cfg = createTestConfig({
      appEnv: 'production',
      corsAllowOrigins: ['https://app.tinwritescode.xyz'],
      authRateLimitRps: 1,
      authRateLimitBurst: 1,
      trustProxyHeaders: true,
      jwtSecret: 'prod-secret-for-proxy-test-32bytes!',
    });

    const srv = await startTestServer({ cfg });
    try {
      const r1 = await fetch(`${srv.baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '1.2.3.4, 203.0.113.5',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
      });
      expect(r1.status).toBe(200);
      expect(r1.headers.get('strict-transport-security')).toContain('max-age=31536000');

      // Different spoofed leftmost IP, SAME rightmost real client IP -> hits same bucket (429).
      const r2 = await fetch(`${srv.baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '5.6.7.8, 203.0.113.5',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
      });
      expect(r2.status).toBe(429);
    } finally {
      await srv.close();
    }
  });

  test('binds random free ephemeral port and shuts down gracefully', async () => {
    const srv = await startTestServer();
    const res = await fetch(`${srv.baseUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });

    await srv.close();
    await expect(fetch(`${srv.baseUrl}/healthz`)).rejects.toThrow();
  });
});
