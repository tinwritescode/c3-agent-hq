import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { z } from 'zod';

import type { AppConfig } from '../../config/config';
import { type Prisma, PrismaClient } from '../../generated/prisma/client';
import type { AppLogger } from '../logger/logger';

export type DatabasePoolConfig = Pick<
  AppConfig,
  | 'databaseUrl'
  | 'dbMaxConns'
  | 'dbMinConns'
  | 'dbMaxConnLifetimeMs'
  | 'dbMaxConnIdleTimeMs'
  | 'dbConnectTimeoutMs'
>;

export type PrismaQueryClient = PrismaClient | Prisma.TransactionClient;

export interface DatabaseCancellationOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

/**
 * Thrown when a PostgreSQL operation is aborted before commit via `AbortSignal`
 * (`pg_cancel_backend`) or transaction-local `statement_timeout` (SQLSTATE `57014`).
 */
export class QueryCanceledError extends Error {
  constructor(message = 'database query canceled due to request timeout', cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'QueryCanceledError';
  }
}

const backendPidRowsSchema = z.array(
  z.object({
    pid: z.coerce.number().int().positive(),
  }),
);

function isPgQueryCanceledError(err: unknown): boolean {
  if (err instanceof QueryCanceledError) {
    return true;
  }
  if (typeof err === 'object' && err !== null) {
    if ('code' in err && err.code === '57014') {
      return true;
    }
    if (
      'meta' in err &&
      typeof err.meta === 'object' &&
      err.meta !== null &&
      'code' in err.meta &&
      err.meta.code === '57014'
    ) {
      return true;
    }
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('canceling statement due to') ||
      msg.includes('57014') ||
      msg.includes('statement timeout')
    );
  }
  return false;
}

export function createPgPool(cfg: DatabasePoolConfig): Pool {
  return new Pool({
    connectionString: cfg.databaseUrl,
    max: cfg.dbMaxConns,
    min: cfg.dbMinConns,
    idleTimeoutMillis: cfg.dbMaxConnIdleTimeMs,
    connectionTimeoutMillis: cfg.dbConnectTimeoutMs,
    maxLifetimeSeconds: Math.max(0, Math.floor(cfg.dbMaxConnLifetimeMs / 1000)),
  });
}

/**
 * Manages the PostgreSQL connection pool (pg.Pool) and Prisma 7 client
 * powered by @prisma/adapter-pg. Verifies connectivity on startup and
 * drains cleanly on NestJS graceful shutdown.
 */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly pool: Pool;
  readonly client: PrismaClient;
  private closed = false;

  constructor(
    private readonly cfg: DatabasePoolConfig,
    private readonly log?: AppLogger,
  ) {
    this.pool = createPgPool(cfg);
    const adapter = new PrismaPg(this.pool);
    this.client = new PrismaClient({ adapter });
  }

  async connect(): Promise<void> {
    await this.client.$connect();
    await this.pool.query('SELECT 1');
    this.log?.info(
      {
        max_conns: this.cfg.dbMaxConns,
        min_conns: this.cfg.dbMinConns,
      },
      'connected to postgresql',
    );
  }

  /**
   * Executes a Prisma database operation with real PostgreSQL cancellation:
   *   - Sets transaction-local `statement_timeout` via `set_config(..., true)` so
   *     PostgreSQL aborts slow/blocked statements before COMMIT even under event-loop load.
   *   - Captures `pg_backend_pid()` and issues `pg_cancel_backend(pid)` when `signal`
   *     aborts (mirroring Go `pgx` canceling in-flight queries on `ctx.Done()`).
   *   - Re-checks `signal.aborted` immediately before transaction COMMIT so timed-out
   *     mutations roll back instead of committing after a `503` response.
   */
  async withCancellation<T>(
    options: DatabaseCancellationOptions,
    fn: (db: PrismaQueryClient) => Promise<T>,
  ): Promise<T> {
    const { signal, timeoutMs } = options;
    if (signal?.aborted) {
      throw new QueryCanceledError();
    }

    const hasTimeout = timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0;
    if (!signal && !hasTimeout) {
      return fn(this.client);
    }

    const effectiveTimeoutMs = hasTimeout ? Math.max(1, Math.floor(timeoutMs)) : 30_000;
    const txTimeoutMs = effectiveTimeoutMs + 1_000;
    const maxWaitMs = Math.min(effectiveTimeoutMs, 5_000);

    try {
      return await this.client.$transaction(
        async (tx) => {
          if (signal?.aborted) {
            throw new QueryCanceledError();
          }

          const rawRows: unknown = await tx.$queryRaw`
            SELECT set_config('statement_timeout', ${String(effectiveTimeoutMs)}, true) AS applied,
                   pg_backend_pid() AS pid
          `;
          const parsedRows = backendPidRowsSchema.parse(rawRows);
          const backendPid = parsedRows[0]?.pid;

          const cancelBackend = (): void => {
            if (backendPid === undefined || this.closed) {
              return;
            }
            const maxConns = this.pool.options.max ?? 10;
            if (this.pool.idleCount > 0 || this.pool.totalCount < maxConns) {
              void this.pool.query('SELECT pg_cancel_backend($1)', [backendPid]).catch(() => {});
            }
          };

          if (signal) {
            if (signal.aborted) {
              cancelBackend();
              throw new QueryCanceledError();
            }
            signal.addEventListener('abort', cancelBackend, { once: true });
          }

          try {
            const result = await fn(tx);
            if (signal?.aborted) {
              throw new QueryCanceledError();
            }
            return result;
          } finally {
            signal?.removeEventListener('abort', cancelBackend);
          }
        },
        {
          maxWait: maxWaitMs,
          timeout: txTimeoutMs,
        },
      );
    } catch (err) {
      if (signal?.aborted || isPgQueryCanceledError(err)) {
        throw new QueryCanceledError('database query canceled due to request timeout', err);
      }
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await this.client.$disconnect();
    await this.pool.end();
  }

  async onModuleDestroy(): Promise<void> {
    await this.disconnect();
  }
}
