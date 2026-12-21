/**
 * Implements IETF draft-ietf-httpapi-idempotency-key-header and RFC 9651 quoted strings
 * behind a narrow persistence seam (`IdempotencyStore`).
 */

export const IDEMPOTENCY_HEADER_NAME = 'Idempotency-Key';
export const IDEMPOTENCY_REPLAYED_HEADER = 'Idempotency-Replayed';
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_IDEMPOTENCY_DB_TIMEOUT_MS = 3_000;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

export const IDEMPOTENCY_STATUS_IN_PROGRESS = 'in_progress' as const;
export const IDEMPOTENCY_STATUS_COMPLETED = 'completed' as const;

export type IdempotencyStatus =
  | typeof IDEMPOTENCY_STATUS_IN_PROGRESS
  | typeof IDEMPOTENCY_STATUS_COMPLETED;

/**
 * Branded normalized idempotency key (non-empty, max 128 chars).
 * Constructed strictly via the verifying type guard `isIdempotencyKey` (never via `as`).
 */
export type IdempotencyKey = string & { readonly __brand: 'IdempotencyKey' };

export function isIdempotencyKey(value: string): value is IdempotencyKey {
  return value.length > 0 && value.length <= MAX_IDEMPOTENCY_KEY_LENGTH && value.trim() === value;
}

export function parseIdempotencyKey(raw: string): IdempotencyKey {
  const trimmed = raw.trim();
  if (!isIdempotencyKey(trimmed)) {
    throw new Error(
      `Idempotency-Key must be between 1 and ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
    );
  }
  return trimmed;
}

/**
 * Branded principal namespace isolating idempotency keys across callers.
 * Constructed strictly via the verifying type guard `isIdempotencyPrincipalId` (never via `as`).
 */
export type IdempotencyPrincipalId = string & { readonly __brand: 'IdempotencyPrincipalId' };

export function isIdempotencyPrincipalId(value: string): value is IdempotencyPrincipalId {
  return value.length > 0 && value.trim() === value;
}

export function parseIdempotencyPrincipalId(raw: string): IdempotencyPrincipalId {
  const trimmed = raw.trim();
  if (!isIdempotencyPrincipalId(trimmed)) {
    throw new Error('idempotency principal id must not be empty');
  }
  return trimmed;
}

/**
 * Composite identity scoping every idempotency record to a single (principal, key) pair.
 */
export interface IdempotencyKeyRef {
  readonly principalId: IdempotencyPrincipalId;
  readonly key: IdempotencyKey;
}

export interface IdempotencyRecord extends IdempotencyKeyRef {
  readonly method: string;
  readonly path: string;
  readonly requestHash: string;
  readonly status: IdempotencyStatus;
  readonly responseCode: number;
  readonly responseBody: Buffer;
  readonly contentType: string;
  readonly responseHeaders: Record<string, string>;
  readonly expiresAt: Date;
}

export interface ClaimInput extends IdempotencyKeyRef {
  readonly method: string;
  readonly path: string;
  readonly requestHash: string;
  readonly expiresAt: Date;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

export type ClaimResult =
  | { readonly acquired: true }
  | { readonly acquired: false; readonly existing: IdempotencyRecord };

export interface StoredResponse {
  readonly statusCode: number;
  readonly body: Buffer;
  readonly contentType: string;
  readonly headers: Record<string, string>;
}

export interface CompleteIdempotencyInput {
  readonly ref: IdempotencyKeyRef;
  readonly response: StoredResponse;
  readonly timeoutMs?: number | undefined;
}

export interface ReleaseIdempotencyInput extends IdempotencyKeyRef {
  readonly timeoutMs?: number | undefined;
}

/**
 * Persistence seam for idempotency keys.
 * Swap `MemoryIdempotencyStore` (unit tests) and `PrismaIdempotencyStore` (PostgreSQL).
 */
export interface IdempotencyStore {
  claim(input: ClaimInput): Promise<ClaimResult>;
  complete(input: CompleteIdempotencyInput): Promise<void>;
  release(input: ReleaseIdempotencyInput): Promise<void>;
}

export const IDEMPOTENCY_STORE_TOKEN = Symbol('IDEMPOTENCY_STORE');
export const IDEMPOTENCY_TTL_MS_TOKEN = Symbol('IDEMPOTENCY_TTL_MS');

/**
 * Thread-safe in-memory IdempotencyStore adapter for fast unit tests.
 */
export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly items = new Map<string, IdempotencyRecord>();
  private readonly now: () => Date;

  constructor(now?: () => Date) {
    this.now = now ?? (() => new Date());
  }

  private compositeKey(ref: IdempotencyKeyRef): string {
    return `${ref.principalId}\0${ref.key}`;
  }

  async claim(input: ClaimInput): Promise<ClaimResult> {
    if (input.signal?.aborted) {
      throw new Error('idempotency claim canceled');
    }
    const compositeKey = this.compositeKey(input);
    const existing = this.items.get(compositeKey);
    if (existing && existing.expiresAt.getTime() > this.now().getTime()) {
      return {
        acquired: false,
        existing: {
          ...existing,
          responseBody: Buffer.from(existing.responseBody),
          responseHeaders: { ...existing.responseHeaders },
        },
      };
    }

    this.items.set(compositeKey, {
      principalId: input.principalId,
      key: input.key,
      method: input.method,
      path: input.path,
      requestHash: input.requestHash,
      status: IDEMPOTENCY_STATUS_IN_PROGRESS,
      responseCode: 0,
      responseBody: Buffer.alloc(0),
      contentType: 'application/json',
      responseHeaders: {},
      expiresAt: input.expiresAt,
    });
    return { acquired: true };
  }

  async complete(input: CompleteIdempotencyInput): Promise<void> {
    const compositeKey = this.compositeKey(input.ref);
    const existing = this.items.get(compositeKey);
    if (!existing) {
      return;
    }

    this.items.set(compositeKey, {
      ...existing,
      status: IDEMPOTENCY_STATUS_COMPLETED,
      responseCode: input.response.statusCode,
      responseBody: Buffer.from(input.response.body),
      contentType: input.response.contentType,
      responseHeaders: { ...input.response.headers },
    });
  }

  async release(input: ReleaseIdempotencyInput): Promise<void> {
    this.items.delete(this.compositeKey(input));
  }
}
