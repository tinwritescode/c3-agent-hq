import { type AppLogger, createSilentLogger } from '../../../platform/logger/logger';

import type { ObjectStoragePort } from './object-storage.port';

export interface AttachmentObjectCleanupOptions {
  readonly storage: ObjectStoragePort;
  readonly log?: AppLogger | undefined;
  readonly maxAttempts?: number | undefined;
  readonly retryBaseDelayMs?: number | undefined;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 100;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * In-process background runner that deletes removed Attachment objects from object storage
 * without blocking HTTP responses, retrying transient failures and supporting deterministic
 * draining during graceful shutdown and tests.
 */
export class AttachmentObjectCleanup {
  private readonly storage: ObjectStoragePort;
  private readonly log: AppLogger;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(options: AttachmentObjectCleanupOptions) {
    this.storage = options.storage;
    this.log = options.log ?? createSilentLogger();
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
  }

  get pendingCount(): number {
    return this.inFlight.size;
  }

  /**
   * Schedules asynchronous deletion of unique non-empty storage keys in the background.
   * Never throws or blocks the calling HTTP handler.
   */
  enqueue(keys: readonly string[]): void {
    const uniqueKeys = [...new Set(keys.map((key) => key.trim()).filter((key) => key !== ''))];
    if (uniqueKeys.length === 0) {
      return;
    }

    const task = this.runDeleteBatch(uniqueKeys);
    this.inFlight.add(task);
    void task.finally(() => {
      this.inFlight.delete(task);
    });
  }

  /**
   * Waits until all currently queued background object deletions finish.
   */
  async drain(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled(this.inFlight);
    }
  }

  private async runDeleteBatch(keys: readonly string[]): Promise<void> {
    // Yield to the event loop so HTTP responses flush before object storage I/O runs.
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    await Promise.all(keys.map((key) => this.deleteWithRetry(key)));
  }

  private async deleteWithRetry(key: string): Promise<void> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        await this.storage.deleteObject({ key });
        return;
      } catch (err) {
        lastError = err;
        if (attempt < this.maxAttempts && this.retryBaseDelayMs > 0) {
          await sleep(this.retryBaseDelayMs * 2 ** (attempt - 1));
        }
      }
    }
    this.log.warn(
      {
        err: lastError,
        storage_key: key,
        attempts: this.maxAttempts,
      },
      'background attachment object deletion failed',
    );
  }
}
