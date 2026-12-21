import { randomUUID } from 'node:crypto';
import { Server as HttpServer } from 'node:http';
import type { Socket } from 'node:net';

import { HttpStatus, type INestApplication } from '@nestjs/common';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { context } from '@opentelemetry/api';
import type express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { cleanupOpenApiDoc } from 'nestjs-zod';
import YAML from 'yaml';

import { type AppConfig, isProduction, parseByteLimit } from '../../config/config';
import { BEARER_SCHEME_NAME } from '../auth/auth.types';
import type { AppLogger } from '../logger/logger';
import type { ErrorReporter } from '../observability/observability';
import { traceRequests } from '../observability/request-tracing';

import { API_SURFACE_TAG_DESCRIPTIONS } from './api-surface';
import {
  C3ValidationPipe,
  createUnsupportedMediaTypeSentinel,
  EMPTY_BODY_SENTINEL,
  isPayloadTooLargeError,
  isServerErrorStatus,
  JSON_PARSE_ERROR_SENTINEL,
  ProblemDetailsFilter,
  recordServerError,
  sendProblemResponse,
} from './problem-details';
import { documentHttpStack, PROBLEM_MODELS } from './problem-responses';
import { isRequestSecure } from './proxy';
import { renderRapiDocHtml } from './rapidoc';
import { createIpRateLimiter } from './rate-limiter';
import { ensureRequestContext } from './request-context';

const ALLOWED_CORS_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const ALLOWED_CORS_HEADERS =
  'Accept, Authorization, Content-Type, X-Request-Id, Idempotency-Key, If-Match, sentry-trace, baggage';
const EXPOSED_CORS_HEADERS =
  'X-Request-Id, ETag, Location, Link, Retry-After, X-RateLimit-Limit, Idempotency-Replayed, X-Export-Engine';

export interface HttpSetupHandle {
  readonly openApiDocument: OpenAPIObject;
  readonly dispose: () => void;
}

/**
 * Normalizes a request path to match Express's default case-insensitive,
 * optional-trailing-slash routing semantics so rate limiters and interceptors
 * can never be bypassed with `/api/v1/auth/token/` or `/API/V1/AUTH/TOKEN`.
 */
export function normalizeRoutePath(rawPath: string): string {
  const withoutTrailing = rawPath.replace(/\/+$/, '');
  return (withoutTrailing === '' ? '/' : withoutTrailing).toLowerCase();
}

/** Health checks and the API docs stay reachable when an IP is over its limit. */
function isRateLimitedPath(rawPath: string): boolean {
  const normalized = normalizeRoutePath(rawPath);
  return !(
    normalized === '/healthz' ||
    normalized === '/docs' ||
    normalized.startsWith('/openapi')
  );
}

function isExpressApp(value: unknown): value is express.Express {
  return (
    typeof value === 'function' &&
    'use' in value &&
    typeof value.use === 'function' &&
    'disable' in value &&
    typeof value.disable === 'function' &&
    'get' in value &&
    typeof value.get === 'function'
  );
}

/**
 * Runtime-checked narrowing for the `node:http.Server` returned by `app.listen(...)`
 * so callers never rely on bare `as HttpServer` type assertions.
 */
export function assertHttpServer(server: unknown): HttpServer {
  if (!isHttpServer(server)) {
    throw new Error('expected Node HTTP server instance from NestJS application');
  }
  return server;
}

function isHttpServer(value: unknown): value is HttpServer {
  return value instanceof HttpServer;
}

export interface ServerTimeoutsConfig {
  readonly readTimeoutMs: number;
  readonly idleTimeoutMs: number;
}

interface ServerWithCheckingInterval {
  connectionsCheckingInterval: number;
}

function hasConnectionsCheckingInterval(
  server: HttpServer,
): server is HttpServer & ServerWithCheckingInterval {
  return (
    'connectionsCheckingInterval' in server &&
    typeof server.connectionsCheckingInterval === 'number'
  );
}

/**
 * Enforces Go C3's `http.Server.{ReadTimeout, IdleTimeout}` semantics deterministically
 * on BOTH Bun and Node.js. Must be invoked BEFORE `app.listen(...)` so Bun/Node's
 * internal `connectionsCheckingInterval` tracking starts with the configured cadence:
 *   - `headersTimeout` / `requestTimeout` + `connectionsCheckingInterval`: enforces
 *     per-request `READ_TIMEOUT` on BOTH fresh AND reused keep-alive sockets (including
 *     partial headers on subsequent requests when `IDLE_TIMEOUT` is longer or `0`).
 *   - Socket-level `headerTimer` & `bodyTimer`: enforces `READ_TIMEOUT` on initial
 *     connections and slow/partial request bodies (only when the request declares a body,
 *     so slow GET handlers are never aborted early).
 *   - Socket-level `idleTimer`: enforces `IDLE_TIMEOUT` between keep-alive requests
 *     (falling back to `READ_TIMEOUT` when `IDLE_TIMEOUT=0`, matching Go `net/http.Server`).
 *   - `writeTimeoutMs`: enforced per-response via the wall-clock middleware in `bootstrapHttpApp`.
 */
export function attachServerTimeouts(params: {
  readonly httpServer: HttpServer;
  readonly cfg: ServerTimeoutsConfig;
}): () => void {
  const { httpServer, cfg } = params;
  const normalizedReadMs = Math.max(cfg.readTimeoutMs, 0);
  const effectiveIdleMs = cfg.idleTimeoutMs > 0 ? cfg.idleTimeoutMs : normalizedReadMs;
  const positiveTimeouts = [normalizedReadMs, effectiveIdleMs].filter((ms) => ms > 0);
  const shortestTimeoutMs = positiveTimeouts.length > 0 ? Math.min(...positiveTimeouts) : 30_000;

  if (hasConnectionsCheckingInterval(httpServer)) {
    httpServer.connectionsCheckingInterval = Math.max(
      10,
      Math.min(30_000, Math.floor(shortestTimeoutMs / 2)),
    );
  }
  httpServer.requestTimeout = normalizedReadMs;
  httpServer.headersTimeout = normalizedReadMs;
  httpServer.keepAliveTimeout = effectiveIdleMs;
  httpServer.setTimeout(0);

  interface SocketTimeoutState {
    headerTimer?: ReturnType<typeof setTimeout> | undefined;
    idleTimer?: ReturnType<typeof setTimeout> | undefined;
    activeRequests: number;
  }

  const socketStates = new WeakMap<Socket, SocketTimeoutState>();
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();

  const trackTimer = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      fn();
    }, ms);
    timer.unref?.();
    activeTimers.add(timer);
    return timer;
  };

  const clearTracked = (timer: ReturnType<typeof setTimeout> | undefined): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      activeTimers.delete(timer);
    }
  };

  const getOrCreateState = (socket: Socket): SocketTimeoutState => {
    let state = socketStates.get(socket);
    if (!state) {
      state = { activeRequests: 0 };
      socketStates.set(socket, state);
    }
    return state;
  };

  const onConnection = (socket: Socket): void => {
    const state = getOrCreateState(socket);
    if (cfg.readTimeoutMs > 0) {
      clearTracked(state.headerTimer);
      state.headerTimer = trackTimer(() => {
        if (state.activeRequests === 0 && !socket.destroyed) {
          socket.destroy();
        }
      }, cfg.readTimeoutMs);
    }

    socket.once('close', () => {
      clearTracked(state.headerTimer);
      clearTracked(state.idleTimer);
      state.headerTimer = undefined;
      state.idleTimer = undefined;
    });
  };

  const onRequest = (req: Request, res: Response): void => {
    const socket = req.socket;
    const state = getOrCreateState(socket);
    clearTracked(state.headerTimer);
    clearTracked(state.idleTimer);
    state.headerTimer = undefined;
    state.idleTimer = undefined;
    state.activeRequests += 1;

    const declaredLen = req.headers['content-length']
      ? Number.parseInt(req.headers['content-length'], 10)
      : 0;
    const expectsBody =
      req.headers['transfer-encoding'] !== undefined ||
      (Number.isFinite(declaredLen) && declaredLen > 0);

    let bodyTimer: ReturnType<typeof setTimeout> | undefined;
    if (cfg.readTimeoutMs > 0 && expectsBody && !req.complete) {
      bodyTimer = trackTimer(() => {
        if (!req.complete && !socket.destroyed) {
          socket.destroy();
        }
      }, cfg.readTimeoutMs);
      const clearBodyTimer = (): void => {
        clearTracked(bodyTimer);
        bodyTimer = undefined;
      };
      req.once('end', clearBodyTimer);
      req.once('close', clearBodyTimer);
    }

    let requestSettled = false;
    const settleRequest = (): void => {
      if (requestSettled) {
        return;
      }
      requestSettled = true;
      clearTracked(bodyTimer);
      bodyTimer = undefined;
      state.activeRequests = Math.max(0, state.activeRequests - 1);
      if (state.activeRequests === 0 && !socket.destroyed && effectiveIdleMs > 0) {
        clearTracked(state.idleTimer);
        state.idleTimer = trackTimer(() => {
          if (state.activeRequests === 0 && !socket.destroyed) {
            socket.destroy();
          }
        }, effectiveIdleMs);
      }
    };

    res.once('finish', settleRequest);
    res.once('close', settleRequest);
  };

  httpServer.on('connection', onConnection);
  httpServer.on('request', onRequest);

  return () => {
    httpServer.off('connection', onConnection);
    httpServer.off('request', onRequest);
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
  };
}

/**
 * Configures the NestJS Express application with C3's complete HTTP stack:
 *   - RequestID (`X-Request-Id`)
 *   - Structured Pino request logger (URI path only, never query string)
 *   - Security headers (`X-Content-Type-Options`, `Referrer-Policy`, production `HSTS`)
 *   - BodyLimit (streaming-safe `413` RFC 9457 Problem Details + rawBody capture for idempotency)
 *   - CORS (auto-disables credentials on `*`, exposes ETag/Location/Link/Retry-After/etc.)
 *   - OpenTelemetry server span per request (does nothing until observability is started)
 *   - Edge IP RateLimiter (4x ceiling, skips `/healthz`, `/docs`, `/openapi*`)
 *   - Auth IP RateLimiter (strict `/api/v1/auth/token` bucket, normalized for trailing slashes & case)
 *   - Wall-clock WriteTimeout (`WRITE_TIMEOUT`) covering full response write completion
 *   - Per-request `AbortController` observing BOTH `REQUEST_TIMEOUT` and client disconnect
 *   - ZodValidationPipe (single source of truth -> `422` strict / `415` media type / `400` empty or bad JSON)
 *   - Global ProblemDetailsFilter (`application/problem+json`, masks 500 causes)
 *   - OpenAPI 3.1.0 at `/openapi.json` & `/openapi.yaml` + RapiDoc UI (1-click TRY + persistent Bearer auth) at `/docs`
 */
export async function bootstrapHttpApp(options: {
  app: INestApplication;
  cfg: AppConfig;
  log: AppLogger;
  reportError?: ErrorReporter;
}): Promise<HttpSetupHandle> {
  const { app, cfg, log, reportError } = options;
  const errorSinks = { log, ...(reportError ? { reportError } : {}) };
  const rawInstance: unknown = app.getHttpAdapter().getInstance();
  if (!isExpressApp(rawInstance)) {
    throw new Error('expected Express HTTP adapter instance from NestJS application');
  }
  const expressApp = rawInstance;
  const disposables: (() => void)[] = [];
  const prod = isProduction(cfg);

  expressApp.disable('x-powered-by');
  expressApp.disable('etag');

  // 1. Request ID propagation / generation.
  expressApp.use((req: Request, res: Response, next: NextFunction) => {
    const incoming = req.headers['x-request-id'];
    const requestId =
      typeof incoming === 'string' && incoming.trim() !== '' ? incoming.trim() : randomUUID();
    res.setHeader('X-Request-Id', requestId);
    next();
  });

  // 2. Structured Pino request logger — logs URI path ONLY (never raw query string).
  expressApp.use((req: Request, res: Response, next: NextFunction) => {
    const startNs = process.hrtime.bigint();
    res.once('finish', () => {
      const latencyMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const fields = {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        latency_ms: Math.round(latencyMs * 1000) / 1000,
        request_id: String(res.getHeader('X-Request-Id') ?? ''),
      };
      if (isServerErrorStatus(res.statusCode)) {
        log.error(fields, 'http request');
      } else {
        log.info(fields, 'http request');
      }
    });
    next();
  });

  // 3. Security headers (nosniff, Referrer-Policy, production HSTS).
  expressApp.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (prod && isRequestSecure(req, cfg.trustProxyHeaders)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    next();
  });

  // 4. CORS (mirrors Echo CORSWithConfig behavior).
  const allowOrigins = cfg.corsAllowOrigins.map((o) => o.trim()).filter((o) => o !== '');
  const allowsWildcard = allowOrigins.includes('*');
  const allowCredentials = allowOrigins.length > 0 && !allowsWildcard;

  expressApp.use((req: Request, res: Response, next: NextFunction) => {
    if (!allowsWildcard && allowOrigins.length > 0) {
      res.append('Vary', 'Origin');
    }
    const origin = req.headers.origin;
    if (origin && (allowsWildcard || allowOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', allowsWildcard ? '*' : origin);
      if (allowCredentials) {
        res.setHeader('Access-Control-Allow-Credentials', 'true');
      }
      res.setHeader('Access-Control-Expose-Headers', EXPOSED_CORS_HEADERS);
    }

    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', ALLOWED_CORS_METHODS);
      res.setHeader('Access-Control-Allow-Headers', ALLOWED_CORS_HEADERS);
      res.status(HttpStatus.NO_CONTENT).end();
      return;
    }

    next();
  });

  // One OpenTelemetry span per request. After CORS, so preflights are not traced.
  expressApp.use(traceRequests);

  // 5. Edge IP ceiling (4x per-principal allowance so multiple authenticated users behind
  //    a shared NAT IP do not throttle each other before hitting their own principal bucket).
  if (cfg.rateLimitRps > 0) {
    const edgeLimiter = createIpRateLimiter({
      rps: cfg.rateLimitRps * 4,
      burst: cfg.rateLimitBurst * 4,
      trustProxyHeaders: cfg.trustProxyHeaders,
      skip: (req) => !isRateLimitedPath(req.path),
    });
    expressApp.use(edgeLimiter.middleware);
    disposables.push(edgeLimiter.dispose);
  }

  // 6. Stricter IP-scoped rate limit dedicated to local token issuance.
  //    Matches normalized path so `/api/v1/auth/token/` or uppercase variants cannot bypass it.
  if (cfg.authRateLimitRps > 0) {
    const authLimiter = createIpRateLimiter({
      rps: cfg.authRateLimitRps,
      burst: cfg.authRateLimitBurst,
      trustProxyHeaders: cfg.trustProxyHeaders,
      skip: (req) => normalizeRoutePath(req.path) !== '/api/v1/auth/token',
    });
    expressApp.use(authLimiter.middleware);
    disposables.push(authLimiter.dispose);
  }

  // 7. Wall-clock response write deadline (mirrors Go's `http.Server.WriteTimeout`, bounding
  //    total response write duration rather than Node's socket-inactivity `setTimeout`).
  if (cfg.writeTimeoutMs > 0) {
    expressApp.use((req: Request, res: Response, next: NextFunction) => {
      const ctx = ensureRequestContext(req);
      const writeTimer = setTimeout(() => {
        if (res.writableFinished) {
          return;
        }
        ctx.timedOut = true;
        ctx.abortController?.abort(new Error('write timeout exceeded'));
        res.destroy(new Error('write timeout exceeded'));
      }, cfg.writeTimeoutMs);
      writeTimer.unref?.();
      const cancelWriteTimer = (): void => {
        clearTimeout(writeTimer);
      };
      ctx.disableWriteTimeout = cancelWriteTimer;
      res.once('finish', cancelWriteTimer);
      res.once('close', cancelWriteTimer);
      next();
    });
  }

  // 8. Per-request cancellation (`AbortController`) honoring BOTH client disconnects AND
  //    `REQUEST_TIMEOUT`, so downstream PostgreSQL queries cancel before committing and
  //    IdempotencyInterceptor preserves lock ownership until mutation outcome is known.
  expressApp.use((req: Request, res: Response, next: NextFunction) => {
    const ctx = ensureRequestContext(req);
    const controller = new AbortController();
    ctx.abortController = controller;
    ctx.timedOut = false;
    ctx.disconnected = false;

    const onDisconnect = (): void => {
      if (res.writableFinished) {
        return;
      }
      ctx.disconnected = true;
      if (!ctx.responseFinalizing && !controller.signal.aborted) {
        controller.abort(new Error('client disconnected'));
      }
    };
    req.once('aborted', onDisconnect);
    res.once('close', onDisconnect);

    if (cfg.requestTimeoutMs > 0) {
      ctx.deadlineMs = Date.now() + cfg.requestTimeoutMs;
      const timer = setTimeout(() => {
        if (res.headersSent || ctx.responseFinalizing || ctx.disconnected) {
          return;
        }
        ctx.timedOut = true;
        controller.abort(new Error('request timeout exceeded'));
        sendProblemResponse({
          req,
          res,
          status: HttpStatus.SERVICE_UNAVAILABLE,
          detail: 'request timeout exceeded',
        });
      }, cfg.requestTimeoutMs);
      timer.unref?.();
      res.once('finish', () => clearTimeout(timer));
      res.once('close', () => clearTimeout(timer));
    }

    next();
  });

  // 9. Universal streaming BodyLimit + rawBody capture + JSON parsing (enforces 413 RFC 9457
  //    for ALL content types, including chunked non-JSON streams, before route execution).
  const bodyLimitBytes = cfg.bodyLimit ? parseByteLimit(cfg.bodyLimit) : 0;

  expressApp.use((req: Request, res: Response, next: NextFunction) => {
    const ctx = ensureRequestContext(req);
    const contentLengthHeader = req.headers['content-length'];
    const hasTransferEncoding = req.headers['transfer-encoding'] !== undefined;
    const declaredLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;

    if (bodyLimitBytes > 0 && Number.isFinite(declaredLength) && declaredLength > bodyLimitBytes) {
      sendProblemResponse({
        req,
        res,
        status: HttpStatus.PAYLOAD_TOO_LARGE,
        detail: 'request body exceeds maximum allowed size',
      });
      return;
    }

    const mayHaveBody =
      hasTransferEncoding ||
      (Number.isFinite(declaredLength) && declaredLength > 0) ||
      req.method === 'POST' ||
      req.method === 'PUT' ||
      req.method === 'PATCH';

    if (!mayHaveBody) {
      next();
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (status: number, detail: string): void => {
      if (settled) return;
      settled = true;
      req.removeAllListeners('data');
      req.removeAllListeners('end');
      // Keep the settled-guarded error listener attached so TCP resets while draining never crash.
      req.resume();
      sendProblemResponse({ req, res, status, detail });
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (bodyLimitBytes > 0 && totalBytes > bodyLimitBytes) {
        fail(HttpStatus.PAYLOAD_TOO_LARGE, 'request body exceeds maximum allowed size');
        return;
      }
      chunks.push(buf);
    });

    req.on('error', () => {
      fail(HttpStatus.BAD_REQUEST, 'failed to read request body');
    });

    req.on('aborted', () => {
      settled = true;
    });

    // Socket events run outside the request's async context, which holds the current trace span.
    const onEnd = context.bind(context.active(), () => {
      if (settled) return;
      settled = true;

      const rawBody = Buffer.concat(chunks);
      ctx.rawBody = rawBody;

      const rawContentType = (req.headers['content-type'] ?? '').trim();
      const mediaType = (rawContentType.split(';')[0] ?? '').trim().toLowerCase();
      const isJson = mediaType === 'application/json' || mediaType.endsWith('+json');

      if (mediaType !== '' && !isJson) {
        // Defer 415 until C3ValidationPipe so routing (404) & BearerAuthGuard (401) run first.
        req.body = createUnsupportedMediaTypeSentinel(mediaType);
      } else if (rawBody.byteLength === 0) {
        // Defer 400 until C3ValidationPipe so routing (404) & BearerAuthGuard (401) run first.
        req.body = EMPTY_BODY_SENTINEL;
      } else {
        try {
          const parsed: unknown = JSON.parse(rawBody.toString('utf8'));
          req.body = parsed;
        } catch {
          // Defer 400 until C3ValidationPipe so routing (404) & BearerAuthGuard (401) run first.
          req.body = JSON_PARSE_ERROR_SENTINEL;
        }
      }

      next();
    });
    req.on('end', onEnd);
  });

  // 10. Global location-aware Zod validation pipe (422 strict / 415 media type / 400 empty or bad JSON)
  //     and global RFC 9457 Problem Details exception filter.
  app.useGlobalPipes(new C3ValidationPipe());
  app.useGlobalFilters(new ProblemDetailsFilter(errorSinks));

  // 11. OpenAPI 3.1.0 Spec + RapiDoc UI at /docs (1-click inline TRY + persist-auth).
  const swaggerBuilder = new DocumentBuilder()
    .setTitle('C3 API')
    .setVersion('1.0.0')
    .setDescription(
      "Clean, idiomatic NestJS (Bun + Prisma) web architecture with OpenAPI 3.1 + RapiDoc (1-click TRY + persistent Bearer auth), Clerk / Bearer JWT auth, RFC 9457 Problem Details, RFC 9110 ETag/If-Match, Idempotency-Key, Keyset Cursor Pagination, and Pino structured logging. Paste a Clerk session JWT (or local dev JWT from POST /api/v1/auth/token when AUTH_PROVIDER=local) into RapiDoc's Authentication panel.",
    )
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Clerk session JWT (AUTH_PROVIDER=clerk) or local dev JWT from POST /api/v1/auth/token (AUTH_PROVIDER=local). Paste only the raw token in RapiDoc; persisted across reloads.',
      },
      BEARER_SCHEME_NAME,
    );
  for (const [tag, description] of Object.entries(API_SURFACE_TAG_DESCRIPTIONS)) {
    swaggerBuilder.addTag(tag, description);
  }

  const rawDocument = SwaggerModule.createDocument(app, swaggerBuilder.build(), {
    extraModels: PROBLEM_MODELS,
  });
  const cleanedDocument = cleanupOpenApiDoc(rawDocument, { version: '3.1' });
  const openApiDocument: OpenAPIObject = {
    ...cleanedDocument,
    openapi: '3.1.0',
  };
  documentHttpStack({ document: openApiDocument, isRateLimited: isRateLimitedPath });

  const openApiJson = JSON.stringify(openApiDocument, null, 2);
  const openApiYaml = YAML.stringify(openApiDocument);
  const docsHtml = renderRapiDocHtml({
    title: 'C3 API — Interactive Docs',
    specUrl: '/openapi.json',
  });

  expressApp.get('/openapi.json', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(HttpStatus.OK).send(openApiJson);
  });

  expressApp.get('/openapi.yaml', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/yaml; charset=utf-8');
    res.status(HttpStatus.OK).send(openApiYaml);
  });

  expressApp.get(['/docs', '/docs/'], (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.method === 'HEAD') {
      res.status(HttpStatus.OK).end();
      return;
    }
    res.status(HttpStatus.OK).send(docsHtml);
  });

  // Configure server-level READ_TIMEOUT / IDLE_TIMEOUT BEFORE app.listen() so Bun/Node's
  // internal `connectionsCheckingInterval` tracking starts with the right cadence.
  const httpServer = assertHttpServer(app.getHttpServer());
  disposables.push(attachServerTimeouts({ httpServer, cfg }));

  // Initialize NestJS routes AFTER all pre-route middlewares & OpenAPI/Scalar routes,
  // then install the Express fallback error handler at the very end.
  await app.init();

  // Express-level error handler fallback (e.g., errors thrown inside raw Express routes).
  expressApp.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      return;
    }
    if (isPayloadTooLargeError(err)) {
      sendProblemResponse({
        req,
        res,
        status: HttpStatus.PAYLOAD_TOO_LARGE,
        detail: 'request body exceeds maximum allowed size',
      });
      return;
    }
    recordServerError({
      ...errorSinks,
      req,
      res,
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      err,
    });
    sendProblemResponse({
      req,
      res,
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      detail: 'internal server error',
    });
  });

  return {
    openApiDocument,
    dispose: () => {
      for (const dispose of disposables) {
        dispose();
      }
    },
  };
}
