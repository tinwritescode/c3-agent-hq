import { createHash } from 'node:crypto';

import {
  type CallHandler,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  type NestInterceptor,
  Optional,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import type { Request, Response } from 'express';
import { catchError, EMPTY, from, mergeMap, type Observable, of } from 'rxjs';

import { QueryCanceledError } from '../database/prisma.service';
import { normalizeRoutePath } from '../httpserver/http-setup';
import {
  internalServerProblem,
  isServerErrorStatus,
  ProblemDetailsException,
} from '../httpserver/problem-details';
import {
  ensureRequestContext,
  getRequestCancellation,
  type RequestContext,
} from '../httpserver/request-context';
import { APP_LOGGER_TOKEN, type AppLogger } from '../logger/logger';

import {
  DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  IDEMPOTENCY_HEADER_NAME,
  IDEMPOTENCY_REPLAYED_HEADER,
  IDEMPOTENCY_STATUS_IN_PROGRESS,
  IDEMPOTENCY_STORE_TOKEN,
  IDEMPOTENCY_TTL_MS_TOKEN,
  type IdempotencyKeyRef,
  type IdempotencyStore,
  isIdempotencyKey,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  parseIdempotencyPrincipalId,
} from './idempotency.types';

/**
 * Response headers captured and replayed alongside the body so replayed responses
 * preserve RFC 9110 ETag / Location / Link semantics.
 */
const REPLAYABLE_HEADERS = ['ETag', 'Location', 'Link'] as const;

export interface HashIdempotentRequestParams {
  readonly method: string;
  readonly path: string;
  readonly rawBody: Buffer;
}

/**
 * Trims whitespace and strips optional RFC 9651 Structured Field double quotes
 * (`Idempotency-Key: "uuid"`) per draft-ietf-httpapi-idempotency-key-header while
 * keeping unquoted keys working.
 */
export function normalizeIdempotencyKey(raw: string | undefined): string {
  if (!raw) {
    return '';
  }
  let key = raw.trim();
  if (key.length >= 2 && key.startsWith('"') && key.endsWith('"')) {
    key = key.slice(1, -1).trim();
  }
  return key;
}

export function hashIdempotentRequest(params: HashIdempotentRequestParams): string {
  const hash = createHash('sha256');
  hash.update(params.method);
  hash.update('\n');
  hash.update(params.path);
  hash.update('\n');
  hash.update(params.rawBody);
  return hash.digest('hex');
}

function getHeaderSingle(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function isWritableChunk(value: unknown): value is string | Uint8Array {
  return typeof value === 'string' || value instanceof Uint8Array;
}

/** Stringifies a chunk Node would reject, so a late bad write never breaks the capture. */
function toWritableChunk(chunk: unknown): string | Uint8Array {
  if (isWritableChunk(chunk)) {
    return chunk;
  }
  if (chunk === undefined || chunk === null) {
    return '';
  }
  return JSON.stringify(chunk);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('idempotency persistence timeout')), timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function collectReplayableHeaders(ctx: RequestContext, res: Response): Record<string, string> {
  const captured: Record<string, string> = {};
  for (const name of REPLAYABLE_HEADERS) {
    const fromCtx = ctx.capturedReplayHeaders[name];
    if (fromCtx && fromCtx !== '') {
      captured[name] = fromCtx;
      continue;
    }
    const val = res.getHeader(name);
    if (typeof val === 'string' && val !== '') {
      captured[name] = val;
    } else if (Array.isArray(val) && val[0]) {
      captured[name] = val[0];
    }
  }
  return captured;
}

/**
 * Enforces Idempotency-Key deduplication for POST endpoints:
 *   - Same key + same payload while in-flight -> 409 Conflict
 *   - Same key + different payload            -> 422 Unprocessable Entity
 *   - Same key + same payload after success   -> exact cached status, headers (incl. ETag, Location, Link),
 *     & body + `Idempotency-Replayed: true`
 *   - Transient 5xx failure                   -> releases key so client can safely retry
 *   - Request timeout or client disconnect mid-flight:
 *       * Retains key ownership (`in_progress`) while the handler is still running so concurrent
 *         retries get `409 Conflict` instead of executing a duplicate mutation.
 *       * If the handler commits despite timeout/disconnect, persists the committed result via
 *         `store.complete()` with a detached PostgreSQL deadline so retries replay `201`.
 *       * Releases the key ONLY after confirming the handler failed/rolled back.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly ttlMs: number;

  constructor(
    @Optional()
    @Inject(IDEMPOTENCY_STORE_TOKEN)
    private readonly store?: IdempotencyStore,
    @Optional()
    @Inject(IDEMPOTENCY_TTL_MS_TOKEN)
    ttlMs?: number,
    @Optional()
    @Inject(APP_LOGGER_TOKEN)
    private readonly log?: AppLogger,
  ) {
    this.ttlMs = ttlMs && ttlMs > 0 ? ttlMs : DEFAULT_IDEMPOTENCY_TTL_MS;
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (!this.store) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    if (req.method !== 'POST') {
      return next.handle();
    }

    // Do not apply idempotency to public auth token issuance.
    if (normalizeRoutePath(req.path) === '/api/v1/auth/token') {
      return next.handle();
    }

    const rawHeader = getHeaderSingle(req.headers[IDEMPOTENCY_HEADER_NAME.toLowerCase()]);
    const normalizedKey = normalizeIdempotencyKey(rawHeader);
    if (normalizedKey === '') {
      return next.handle();
    }
    if (!isIdempotencyKey(normalizedKey)) {
      throw new ProblemDetailsException({
        status: HttpStatus.BAD_REQUEST,
        detail: `Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
      });
    }

    const ctx = ensureRequestContext(req);
    const rawBody =
      ctx.rawBody ??
      (req.body !== undefined && req.body !== null && typeof req.body === 'object'
        ? Buffer.from(JSON.stringify(req.body), 'utf8')
        : Buffer.alloc(0));

    const ref: IdempotencyKeyRef = {
      principalId: parseIdempotencyPrincipalId(ctx.principal?.user_id ?? 'anonymous'),
      key: normalizedKey,
    };
    const requestHash = hashIdempotentRequest({
      method: req.method,
      path: normalizeRoutePath(req.path),
      rawBody,
    });

    const cancellation = getRequestCancellation(req);
    let claimResult: Awaited<ReturnType<IdempotencyStore['claim']>>;
    try {
      claimResult = await this.store.claim({
        principalId: ref.principalId,
        key: ref.key,
        method: req.method,
        path: normalizeRoutePath(req.path),
        requestHash,
        expiresAt: new Date(Date.now() + this.ttlMs),
        signal: cancellation.signal,
        timeoutMs: cancellation.timeoutMs,
      });
    } catch (err) {
      if (err instanceof QueryCanceledError || ctx.timedOut || ctx.disconnected) {
        if (!res.headersSent && !ctx.disconnected && !res.destroyed) {
          throw new ProblemDetailsException({
            status: HttpStatus.SERVICE_UNAVAILABLE,
            detail: 'request timeout exceeded',
          });
        }
        return EMPTY;
      }
      throw internalServerProblem(this.log, err);
    }

    if (!claimResult.acquired) {
      const existing = claimResult.existing;
      if (existing.requestHash !== requestHash) {
        throw new ProblemDetailsException({
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          detail: 'Idempotency-Key was already used with a different request payload',
        });
      }
      if (existing.status === IDEMPOTENCY_STATUS_IN_PROGRESS) {
        throw new ProblemDetailsException({
          status: HttpStatus.CONFLICT,
          detail: 'a request with this Idempotency-Key is currently in progress',
        });
      }

      const contentType = existing.contentType || 'application/json';
      res.setHeader('Content-Type', contentType);
      for (const [name, value] of Object.entries(existing.responseHeaders)) {
        if (value !== '') {
          res.setHeader(name, value);
        }
      }
      res.setHeader(IDEMPOTENCY_REPLAYED_HEADER, 'true');
      res.status(existing.responseCode).send(existing.responseBody);
      return EMPTY;
    }

    // If the request already timed out or client disconnected while claiming the lock,
    // never invoke downstream mutation; release the unused lock with a detached DB timeout.
    if (ctx.timedOut || ctx.disconnected || ctx.abortController?.signal.aborted) {
      await this.releaseKey({
        store: this.store,
        ref,
        failureMessage: 'idempotency release after pre-handler cancellation failed',
      });
      return EMPTY;
    }

    const rawDeclaredStatus: unknown = Reflect.getMetadata(
      HTTP_CODE_METADATA,
      context.getHandler(),
    );
    const declaredStatus = typeof rawDeclaredStatus === 'number' ? rawDeclaredStatus : undefined;
    const store = this.store;

    // Intercept res.write / res.end so we capture the exact serialized response
    // (including NestJS controller outputs AND ProblemDetailsFilter 4xx/5xx responses)
    // and guarantee store.complete() / store.release() finishes BEFORE flushing to the client.
    this.installResponseCapture({ ctx, res, ref, store });

    // Retain lock ownership until the handler observable settles — NEVER release early on
    // socket close while the mutation is still in flight:
    //   - Handler commits after timeout/disconnect -> persist committed result via detached
    //     store.complete() so retries replay 201 (zero duplicates, zero permanent 409).
    //   - Handler fails/aborts after timeout/disconnect -> release lock via detached
    //     store.release() so retries can proceed cleanly.
    return next.handle().pipe(
      mergeMap((value: unknown) => {
        if (!ctx.timedOut && !ctx.disconnected && !res.destroyed) {
          return of(value);
        }
        const statusCode = declaredStatus ?? HttpStatus.CREATED;
        const bodyBuf =
          value === undefined
            ? Buffer.alloc(0)
            : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
        const headers = collectReplayableHeaders(ctx, res);

        return from(
          withTimeout(
            store.complete({
              ref,
              response: {
                statusCode,
                body: bodyBuf,
                contentType: 'application/json; charset=utf-8',
                headers,
              },
              timeoutMs: DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS,
            }),
            DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS,
          ).catch((err: unknown) => {
            this.log?.error({ err }, 'idempotency detached complete failed');
          }),
        ).pipe(mergeMap(() => EMPTY));
      }),
      catchError((err: unknown) => {
        if (ctx.timedOut || ctx.disconnected || res.headersSent || res.destroyed) {
          return from(
            this.releaseKey({ store, ref, failureMessage: 'idempotency detached release failed' }),
          ).pipe(mergeMap(() => EMPTY));
        }
        throw err;
      }),
    );
  }

  /** Releases the key under a detached database deadline. A failure is logged, never thrown. */
  private async releaseKey(params: {
    readonly store: IdempotencyStore;
    readonly ref: IdempotencyKeyRef;
    readonly failureMessage: string;
  }): Promise<void> {
    const { store, ref, failureMessage } = params;
    try {
      await withTimeout(
        store.release({ ...ref, timeoutMs: DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS }),
        DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS,
      );
    } catch (err) {
      this.log?.error({ err }, failureMessage);
    }
  }

  private installResponseCapture(params: {
    readonly ctx: RequestContext;
    readonly res: Response;
    readonly ref: IdempotencyKeyRef;
    readonly store: IdempotencyStore;
  }): void {
    const { ctx, res, ref, store } = params;
    const chunks: Buffer[] = [];
    let finalized = false;
    let ended = false;

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    const collectChunk = (chunk: unknown, encoding?: BufferEncoding): void => {
      if (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array) {
        chunks.push(Buffer.from(chunk));
      } else if (typeof chunk === 'string') {
        chunks.push(Buffer.from(chunk, encoding ?? 'utf8'));
      }
    };

    const finalizeAndPersist = async (): Promise<void> => {
      if (finalized) {
        return;
      }
      finalized = true;

      // If the request timed out or disconnected while downstream persistence is still running,
      // retain the in-progress lock until the mergeMap/catchError above settles the outcome.
      if (ctx.timedOut || ctx.disconnected || ctx.abortController?.signal.aborted) {
        return;
      }

      const statusCode = res.statusCode || HttpStatus.OK;
      if (isServerErrorStatus(statusCode)) {
        await this.releaseKey({ store, ref, failureMessage: 'idempotency release failed' });
        return;
      }

      const ctRaw = res.getHeader('Content-Type');
      const contentType =
        typeof ctRaw === 'string'
          ? ctRaw
          : Array.isArray(ctRaw)
            ? (ctRaw[0] ?? 'application/json')
            : 'application/json';

      const capturedHeaders = collectReplayableHeaders(ctx, res);

      try {
        await withTimeout(
          store.complete({
            ref,
            response: {
              statusCode,
              body: Buffer.concat(chunks),
              contentType,
              headers: capturedHeaders,
            },
            timeoutMs: DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS,
          }),
          DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS,
        );
      } catch (err) {
        // Do not release a committed non-5xx mutation: keep lock rather than risk duplicate execution.
        this.log?.error({ err }, 'idempotency complete failed');
      }
    };

    function interceptedWrite(
      chunk: unknown,
      callback?: (error: Error | null | undefined) => void,
    ): boolean;
    function interceptedWrite(
      chunk: unknown,
      encoding: BufferEncoding,
      callback?: (error: Error | null | undefined) => void,
    ): boolean;
    function interceptedWrite(
      chunk: unknown,
      encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
      cb?: (error: Error | null | undefined) => void,
    ): boolean {
      const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
      collectChunk(chunk, encoding);
      const safeChunk = toWritableChunk(chunk);
      if (typeof encodingOrCb === 'function') {
        return origWrite(safeChunk, encodingOrCb);
      }
      if (encoding !== undefined) {
        return origWrite(safeChunk, encoding, cb);
      }
      return origWrite(safeChunk, cb);
    }

    function interceptedEnd(cb?: () => void): Response;
    function interceptedEnd(chunk: unknown, cb?: () => void): Response;
    function interceptedEnd(chunk: unknown, encoding: BufferEncoding, cb?: () => void): Response;
    function interceptedEnd(
      chunkOrCb?: unknown,
      encodingOrCb?: BufferEncoding | (() => void),
      cb?: () => void,
    ): Response {
      if (ended) {
        return res;
      }
      ended = true;
      // Prevent the timeout timer from firing a 503 while store.complete() is flushing.
      ctx.responseFinalizing = true;

      const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
      if (typeof chunkOrCb !== 'function') {
        collectChunk(chunkOrCb, encoding);
      }

      const invokeOrigEnd = (): void => {
        if (typeof chunkOrCb === 'function') {
          origEnd(() => {
            Reflect.apply(chunkOrCb, res, []);
          });
        } else if (chunkOrCb !== undefined) {
          const safeChunk = toWritableChunk(chunkOrCb);
          if (typeof encodingOrCb === 'function') {
            origEnd(safeChunk, encodingOrCb);
          } else if (encoding !== undefined) {
            origEnd(safeChunk, encoding, cb);
          } else {
            origEnd(safeChunk, cb);
          }
        } else {
          origEnd();
        }
      };

      void finalizeAndPersist().finally(invokeOrigEnd);
      return res;
    }

    res.write = interceptedWrite;
    res.end = interceptedEnd;
  }
}
