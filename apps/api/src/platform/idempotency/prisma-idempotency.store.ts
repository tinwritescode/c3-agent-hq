import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { PrismaService } from '../database/prisma.service';

import {
  type ClaimInput,
  type ClaimResult,
  type CompleteIdempotencyInput,
  DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS,
  IDEMPOTENCY_STATUS_COMPLETED,
  IDEMPOTENCY_STATUS_IN_PROGRESS,
  type IdempotencyRecord,
  type IdempotencyStatus,
  type IdempotencyStore,
  parseIdempotencyKey,
  parseIdempotencyPrincipalId,
  type ReleaseIdempotencyInput,
} from './idempotency.types';

const responseHeadersSchema = z.record(z.string(), z.string());
const idempotencyStatusSchema = z.enum([
  IDEMPOTENCY_STATUS_IN_PROGRESS,
  IDEMPOTENCY_STATUS_COMPLETED,
]);

/**
 * Strictly validates persisted response headers at the PostgreSQL boundary.
 * Never coerces corrupted JSONB into `{}` so replay headers can never silently disappear.
 */
function parseStoredHeadersStrict(raw: unknown): Record<string, string> {
  const parsed = responseHeadersSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`corrupted idempotency response_headers in database: ${parsed.error.message}`);
  }
  return parsed.data;
}

/**
 * Strictly validates persisted idempotency status at the PostgreSQL boundary.
 * Never coerces unknown statuses into `in_progress` (which would cause permanent 409s).
 */
function parseStoredStatusStrict(raw: unknown): IdempotencyStatus {
  const parsed = idempotencyStatusSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`corrupted idempotency status in database: ${String(raw)}`);
  }
  return parsed.data;
}

/**
 * PostgreSQL-backed idempotency store using Prisma.
 * Uses atomic `INSERT ... ON CONFLICT (principal_id, key) DO NOTHING` under PostgreSQL
 * cancellation (`PrismaService.withCancellation`):
 *   - `claim()` honors the active HTTP request `AbortSignal` & remaining `REQUEST_TIMEOUT`
 *     (matching Go C3's `PostgresStore.Claim(ctx, ...)`).
 *   - `complete()` and `release()` run with a detached transaction-local `statement_timeout`
 *     so PostgreSQL bounds them even after an HTTP request times out or disconnects.
 */
@Injectable()
export class PrismaIdempotencyStore implements IdempotencyStore {
  private readonly now: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    now?: () => Date,
  ) {
    this.now = now ?? (() => new Date());
  }

  async claim(input: ClaimInput): Promise<ClaimResult> {
    return this.prisma.withCancellation(
      {
        signal: input.signal,
        timeoutMs: input.timeoutMs,
      },
      async (db) => {
        for (let attempt = 0; attempt < 2; attempt++) {
          // 1. Prune expired key for this (principal_id, key) pair.
          await db.idempotencyKey.deleteMany({
            where: {
              principalId: input.principalId,
              key: input.key,
              expiresAt: { lte: this.now() },
            },
          });

          // 2. Atomic INSERT ... ON CONFLICT (principal_id, key) DO NOTHING.
          const affected = await db.$executeRaw`
            INSERT INTO idempotency_keys (
              principal_id, key, method, path, request_hash, status, expires_at
            )
            VALUES (
              ${input.principalId},
              ${input.key},
              ${input.method},
              ${input.path},
              ${input.requestHash},
              'in_progress',
              ${input.expiresAt}
            )
            ON CONFLICT (principal_id, key) DO NOTHING
          `;

          if (affected === 1) {
            return { acquired: true };
          }

          // 3. Key already exists -> fetch it.
          const existing = await db.idempotencyKey.findUnique({
            where: {
              principalId_key: {
                principalId: input.principalId,
                key: input.key,
              },
            },
          });

          if (!existing) {
            // Conflicting in-flight record was released concurrently; retry acquiring once.
            if (attempt === 0) {
              continue;
            }
            throw new Error('failed to acquire idempotency key after concurrent release');
          }

          const record: IdempotencyRecord = {
            principalId: parseIdempotencyPrincipalId(existing.principalId),
            key: parseIdempotencyKey(existing.key),
            method: existing.method,
            path: existing.path,
            requestHash: existing.requestHash,
            status: parseStoredStatusStrict(existing.status),
            responseCode: existing.responseCode,
            responseBody: Buffer.from(existing.responseBody),
            contentType: existing.contentType,
            responseHeaders: parseStoredHeadersStrict(existing.responseHeaders),
            expiresAt: existing.expiresAt,
          };

          return { acquired: false, existing: record };
        }

        throw new Error('failed to acquire idempotency key after concurrent release');
      },
    );
  }

  async complete(input: CompleteIdempotencyInput): Promise<void> {
    const detachedTimeoutMs = input.timeoutMs ?? DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS;
    await this.prisma.withCancellation({ timeoutMs: detachedTimeoutMs }, async (db) => {
      await db.idempotencyKey.updateMany({
        where: {
          principalId: input.ref.principalId,
          key: input.ref.key,
        },
        data: {
          status: IDEMPOTENCY_STATUS_COMPLETED,
          responseCode: input.response.statusCode,
          responseBody: new Uint8Array(input.response.body),
          contentType: input.response.contentType,
          responseHeaders: input.response.headers,
        },
      });
    });
  }

  async release(input: ReleaseIdempotencyInput): Promise<void> {
    const detachedTimeoutMs = input.timeoutMs ?? DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS;
    await this.prisma.withCancellation({ timeoutMs: detachedTimeoutMs }, async (db) => {
      await db.idempotencyKey.deleteMany({
        where: {
          principalId: input.principalId,
          key: input.key,
        },
      });
    });
  }
}
