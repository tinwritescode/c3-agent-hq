import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

import { ProblemDetailsException, sendProblemResponse } from './problem-details';
import { extractRealIp } from './proxy';
import { getRequestContext } from './request-context';

const RATE_LIMIT_EXCEEDED_DETAIL = 'rate limit exceeded; retry shortly';

interface BucketEntry {
  tokens: number;
  lastRefillMs: number;
  lastSeenMs: number;
}

/**
 * In-memory token-bucket rate limiter store with periodic idle cleanup.
 * Mirrors Echo's `RateLimiterMemoryStore` backed by `golang.org/x/time/rate`.
 */
export class MemoryTokenBucketStore {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly cleanupTimer: ReturnType<typeof setInterval>;

  constructor(
    readonly rps: number,
    readonly burst: number,
    private readonly expiresInMs: number,
  ) {
    const interval = Math.max(10_000, Math.floor(expiresInMs / 2));
    this.cleanupTimer = setInterval(() => this.pruneExpired(), interval);
    this.cleanupTimer.unref?.();
  }

  allow(key: string, nowMs: number = Date.now()): boolean {
    let entry = this.buckets.get(key);
    if (!entry) {
      entry = {
        tokens: this.burst,
        lastRefillMs: nowMs,
        lastSeenMs: nowMs,
      };
      this.buckets.set(key, entry);
    } else {
      const elapsedSec = Math.max(0, (nowMs - entry.lastRefillMs) / 1000);
      entry.tokens = Math.min(this.burst, entry.tokens + elapsedSec * this.rps);
      entry.lastRefillMs = nowMs;
      entry.lastSeenMs = nowMs;
    }

    if (entry.tokens >= 1) {
      entry.tokens -= 1;
      return true;
    }
    return false;
  }

  private pruneExpired(): void {
    const cutoff = Date.now() - this.expiresInMs;
    for (const [key, entry] of this.buckets.entries()) {
      if (entry.lastSeenMs < cutoff) {
        this.buckets.delete(key);
      }
    }
  }

  dispose(): void {
    clearInterval(this.cleanupTimer);
    this.buckets.clear();
  }
}

export function normalizeRateLimitParams(
  rps: number,
  burst: number,
): {
  effectiveBurst: number;
  retryAfterHeader: string;
  limitHeader: string;
} {
  const effectiveBurst = burst < 1 ? Math.max(1, Math.ceil(rps)) : burst;
  const retryAfter = Math.max(1, Math.ceil(1 / rps));
  return {
    effectiveBurst,
    retryAfterHeader: String(retryAfter),
    limitHeader: String(effectiveBurst),
  };
}

export interface IpRateLimiterMiddlewareResult {
  readonly middleware: (req: Request, res: Response, next: NextFunction) => void;
  readonly dispose: () => void;
}

/**
 * Builds an IP-scoped Express rate-limiting middleware keying strictly on `extractRealIp`
 * so unauthenticated callers cannot bypass limits by forging Authorization headers.
 * Evaluated responses emit `X-RateLimit-Limit`; 429 responses (RFC 6585 §4) include
 * `Retry-After` (RFC 9110 §10.2.3) as RFC 9457 Problem Details.
 */
export function createIpRateLimiter(options: {
  rps: number;
  burst: number;
  trustProxyHeaders: boolean;
  skip: (req: Request) => boolean;
  expiresInMs?: number;
}): IpRateLimiterMiddlewareResult {
  if (options.rps <= 0) {
    return {
      middleware: (_req, _res, next) => next(),
      dispose: () => {},
    };
  }

  const { effectiveBurst, retryAfterHeader, limitHeader } = normalizeRateLimitParams(
    options.rps,
    options.burst,
  );
  const store = new MemoryTokenBucketStore(
    options.rps,
    effectiveBurst,
    options.expiresInMs ?? 3 * 60 * 1000,
  );

  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    if (options.skip(req)) {
      next();
      return;
    }

    const clientIp = extractRealIp(req, options.trustProxyHeaders);
    res.setHeader('X-RateLimit-Limit', limitHeader);

    if (!store.allow(clientIp)) {
      sendProblemResponse({
        req,
        res,
        status: HttpStatus.TOO_MANY_REQUESTS,
        detail: RATE_LIMIT_EXCEEDED_DETAIL,
        headers: { 'Retry-After': retryAfterHeader },
      });
      return;
    }

    next();
  };

  return {
    middleware,
    dispose: () => store.dispose(),
  };
}

export interface PrincipalRateLimitOptions {
  readonly rps: number;
  readonly burst: number;
}

export const PRINCIPAL_RATE_LIMIT_OPTIONS_TOKEN = Symbol('PRINCIPAL_RATE_LIMIT_OPTIONS');
export const PRINCIPAL_RATE_LIMIT_STORE_TOKEN = Symbol('PRINCIPAL_RATE_LIMIT_STORE');

/**
 * Shared singleton store holder exported by AuthModule so every protected module
 * (`/api/v1/auth/me`, `/api/v1/notes`, etc.) shares ONE bucket per verified user.
 */
@Injectable()
export class PrincipalRateLimitStore implements OnModuleDestroy {
  readonly bucket: MemoryTokenBucketStore | null;
  readonly limitHeader: string;
  readonly retryAfterHeader: string;

  constructor(
    @Optional()
    @Inject(PRINCIPAL_RATE_LIMIT_OPTIONS_TOKEN)
    options?: PrincipalRateLimitOptions,
  ) {
    if (!options || options.rps <= 0) {
      this.bucket = null;
      this.limitHeader = '';
      this.retryAfterHeader = '';
      return;
    }

    const { effectiveBurst, retryAfterHeader, limitHeader } = normalizeRateLimitParams(
      options.rps,
      options.burst,
    );
    this.bucket = new MemoryTokenBucketStore(options.rps, effectiveBurst, 5 * 60 * 1000);
    this.limitHeader = limitHeader;
    this.retryAfterHeader = retryAfterHeader;
  }

  onModuleDestroy(): void {
    this.bucket?.dispose();
  }
}

/**
 * Post-authentication NestJS guard keyed strictly on verified `req.principal.user_id`.
 * Multiple JWTs belonging to the same user share one bucket across all modules, while
 * distinct users behind a shared NAT IP do not throttle each other.
 */
@Injectable()
export class PrincipalRateLimitGuard implements CanActivate {
  constructor(
    @Optional()
    @Inject(PRINCIPAL_RATE_LIMIT_STORE_TOKEN)
    private readonly store?: PrincipalRateLimitStore,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.store?.bucket) {
      return true;
    }
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const userId = getRequestContext(req)?.principal?.user_id;
    if (!userId) {
      return true;
    }

    res.setHeader('X-RateLimit-Limit', this.store.limitHeader);
    if (!this.store.bucket.allow(userId)) {
      throw new ProblemDetailsException({
        status: HttpStatus.TOO_MANY_REQUESTS,
        detail: RATE_LIMIT_EXCEEDED_DETAIL,
        headers: { 'Retry-After': this.store.retryAfterHeader },
      });
    }

    return true;
  }
}
