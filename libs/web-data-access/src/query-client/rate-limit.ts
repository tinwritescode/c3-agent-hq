import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

import { apiFailure } from '../errors';

/** A rate-limited query currently waiting out its `Retry-After` delay before retrying. */
export interface ActiveRateLimit {
  /** Epoch time in milliseconds when the next retry is scheduled. */
  readonly retryAt: number;
  /** The request id of the `429` response, for support logs if retries keep failing. */
  readonly requestId: string;
}

interface RateLimitStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ActiveRateLimit | null;
}

const stores = new WeakMap<QueryClient, RateLimitStore>();

/**
 * Watches a `QueryClient`'s cache so the UI can show a live `Retry-After` countdown while any
 * query is waiting to retry after a `429`, and clears it as soon as the retry succeeds or gives up.
 */
export function trackRateLimits(queryClient: QueryClient): void {
  rateLimitStoreFor(queryClient);
}

/** Returns the longest active `429` retry wait in the current `QueryClient`, or `null`. */
export function useRateLimit(): ActiveRateLimit | null {
  const store = rateLimitStoreFor(useQueryClient());
  return useSyncExternalStore(store.subscribe, store.getSnapshot, () => null);
}

/** Whole seconds remaining until `retryAt`, rounded up so `1s` stays visible until the retry fires. */
export function remainingSeconds(retryAt: number, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((retryAt - now) / 1000));
}

/** Counts down whole seconds until `retryAt` (epoch ms), ticking on each whole-second boundary. */
export function useCountdownSeconds(retryAt: number | null): number {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (retryAt === null) {
        return () => undefined;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;

      const schedule = () => {
        const remainingMs = retryAt - Date.now();
        if (remainingMs <= 0) {
          return;
        }
        const nextTickMs = ((remainingMs - 1) % 1000) + 1;
        timer = setTimeout(() => {
          onStoreChange();
          schedule();
        }, nextTickMs);
      };

      schedule();
      return () => {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      };
    },
    [retryAt],
  );

  return useSyncExternalStore(
    subscribe,
    () => (retryAt === null ? 0 : remainingSeconds(retryAt)),
    () => 0,
  );
}

function rateLimitStoreFor(queryClient: QueryClient): RateLimitStore {
  const existing = stores.get(queryClient);
  if (existing !== undefined) {
    return existing;
  }

  const entries = new Map<string, ActiveRateLimit>();
  const listeners = new Set<() => void>();
  let snapshot: ActiveRateLimit | null = null;

  const publish = () => {
    let next: ActiveRateLimit | null = null;
    for (const entry of entries.values()) {
      if (next === null || entry.retryAt > next.retryAt) {
        next = entry;
      }
    }
    if (
      snapshot?.retryAt === next?.retryAt &&
      snapshot?.requestId === next?.requestId &&
      (snapshot === null) === (next === null)
    ) {
      return;
    }
    snapshot = next;
    for (const listener of listeners) {
      listener();
    }
  };

  queryClient.getQueryCache().subscribe((event) => {
    const { queryHash } = event.query;

    if (event.type === 'removed') {
      if (entries.delete(queryHash)) {
        publish();
      }
      return;
    }

    if (event.type !== 'updated') {
      return;
    }

    if (event.action.type === 'failed') {
      const failure = apiFailure(event.action.error);
      if (failure?.kind === 'rate-limited') {
        entries.set(queryHash, {
          retryAt: Date.now() + failure.retryAfterMs,
          requestId: failure.requestId,
        });
        publish();
        return;
      }
      if (entries.delete(queryHash)) {
        publish();
      }
      return;
    }

    if (
      event.action.type === 'success' ||
      event.action.type === 'error' ||
      event.query.state.fetchStatus === 'idle'
    ) {
      if (entries.delete(queryHash)) {
        publish();
      }
    }
  });

  const store: RateLimitStore = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
  };

  stores.set(queryClient, store);
  return store;
}
