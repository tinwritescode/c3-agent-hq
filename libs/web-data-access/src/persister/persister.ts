import {
  dehydrate,
  type DehydratedState,
  hydrate,
  onlineManager,
  type QueryClient,
} from '@tanstack/react-query';
import { z } from 'zod';

const HOUR_MS = 60 * 60 * 1000;

export const QUERY_CACHE_DB_NAME = 'c3-query-cache';
export const QUERY_CACHE_STORE_NAME = 'cache';
export const QUERY_CACHE_KEY = 'tanstack-query';
export const QUERY_CACHE_BUSTER = 'v1';
export const QUERY_CACHE_MAX_AGE_MS = 24 * HOUR_MS;
const DEFAULT_THROTTLE_MS = 250;

type UnknownRecord = Record<string, unknown>;

const QUERY_STATUSES: ReadonlySet<string> = new Set(['pending', 'error', 'success']);
const FETCH_STATUSES: ReadonlySet<string> = new Set(['fetching', 'paused', 'idle']);
const MUTATION_STATUSES: ReadonlySet<string> = new Set(['idle', 'pending', 'success', 'error']);

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isQueryStatus(value: unknown): value is 'pending' | 'error' | 'success' {
  return typeof value === 'string' && QUERY_STATUSES.has(value);
}

function isFetchStatus(value: unknown): value is 'fetching' | 'paused' | 'idle' {
  return typeof value === 'string' && FETCH_STATUSES.has(value);
}

function isMutationStatus(value: unknown): value is 'idle' | 'pending' | 'success' | 'error' {
  return typeof value === 'string' && MUTATION_STATUSES.has(value);
}

function parseDehydratedQuery(value: unknown): DehydratedState['queries'][number] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { queryHash, queryKey, dehydratedAt, queryType, meta, state } = value;
  if (
    typeof queryHash !== 'string' ||
    !Array.isArray(queryKey) ||
    typeof dehydratedAt !== 'number' ||
    !isRecord(state)
  ) {
    return undefined;
  }
  if (queryType !== undefined && queryType !== 'infinite') {
    return undefined;
  }
  if (meta !== undefined && !isRecord(meta)) {
    return undefined;
  }
  const {
    data,
    dataUpdateCount,
    dataUpdatedAt,
    error,
    errorUpdateCount,
    errorUpdatedAt,
    fetchFailureCount,
    fetchFailureReason,
    fetchMeta,
    isInvalidated,
    status,
    fetchStatus,
  } = state;
  if (
    typeof dataUpdateCount !== 'number' ||
    typeof dataUpdatedAt !== 'number' ||
    error !== null ||
    typeof errorUpdateCount !== 'number' ||
    typeof errorUpdatedAt !== 'number' ||
    typeof fetchFailureCount !== 'number' ||
    fetchFailureReason !== null ||
    (fetchMeta !== null && !isRecord(fetchMeta)) ||
    typeof isInvalidated !== 'boolean' ||
    !isQueryStatus(status) ||
    !isFetchStatus(fetchStatus)
  ) {
    return undefined;
  }
  const result: DehydratedState['queries'][number] = {
    queryHash,
    queryKey,
    dehydratedAt,
    state: {
      data,
      dataUpdateCount,
      dataUpdatedAt,
      error: null,
      errorUpdateCount,
      errorUpdatedAt,
      fetchFailureCount,
      fetchFailureReason: null,
      fetchMeta,
      isInvalidated,
      status,
      fetchStatus,
    },
  };
  if (queryType === 'infinite') {
    result.queryType = 'infinite';
  }
  if (meta !== undefined) {
    result.meta = meta;
  }
  return result;
}

function parseDehydratedMutation(value: unknown): DehydratedState['mutations'][number] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { mutationKey, meta, scope, state } = value;
  if (!isRecord(state)) {
    return undefined;
  }
  if (mutationKey !== undefined && !Array.isArray(mutationKey)) {
    return undefined;
  }
  if (meta !== undefined && !isRecord(meta)) {
    return undefined;
  }
  if (scope !== undefined && (!isRecord(scope) || typeof scope['id'] !== 'string')) {
    return undefined;
  }
  const {
    context,
    data,
    error,
    failureCount,
    failureReason,
    isPaused,
    status,
    variables,
    submittedAt,
  } = state;
  if (
    error !== null ||
    typeof failureCount !== 'number' ||
    failureReason !== null ||
    typeof isPaused !== 'boolean' ||
    !isMutationStatus(status) ||
    typeof submittedAt !== 'number'
  ) {
    return undefined;
  }
  const result: DehydratedState['mutations'][number] = {
    state: {
      context,
      data,
      error: null,
      failureCount,
      failureReason: null,
      isPaused,
      status,
      variables,
      submittedAt,
    },
  };
  if (mutationKey !== undefined) {
    result.mutationKey = mutationKey;
  }
  if (meta !== undefined) {
    result.meta = meta;
  }
  if (scope !== undefined && isRecord(scope) && typeof scope['id'] === 'string') {
    result.scope = { id: scope['id'] };
  }
  return result;
}

function parsePersistedQueryCache(raw: unknown): PersistedQueryCache | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const { timestamp, buster, state } = raw;
  if (typeof timestamp !== 'number' || typeof buster !== 'string' || !isRecord(state)) {
    return undefined;
  }
  const { queries: rawQueries, mutations: rawMutations } = state;
  if (!Array.isArray(rawQueries) || !Array.isArray(rawMutations)) {
    return undefined;
  }
  const queries: DehydratedState['queries'] = [];
  for (const item of rawQueries) {
    const parsed = parseDehydratedQuery(item);
    if (parsed === undefined) {
      return undefined;
    }
    queries.push(parsed);
  }
  const mutations: DehydratedState['mutations'] = [];
  for (const item of rawMutations) {
    const parsed = parseDehydratedMutation(item);
    if (parsed === undefined) {
      return undefined;
    }
    mutations.push(parsed);
  }
  return { timestamp, buster, state: { queries, mutations } };
}

const persistedQueryCacheSchema = z.custom<PersistedQueryCache>(
  (value) => parsePersistedQueryCache(value) !== undefined,
);

export interface PersistedQueryCache {
  readonly timestamp: number;
  readonly buster: string;
  readonly state: DehydratedState;
}

export interface QueryCachePersister {
  persist(cache: PersistedQueryCache): Promise<void>;
  restore(): Promise<PersistedQueryCache | undefined>;
  remove(): Promise<void>;
}

export interface IndexedDbPersisterOptions {
  readonly dbName?: string;
  readonly storeName?: string;
  readonly key?: string;
}

/**
 * Stores TanStack Query's dehydrated cache in IndexedDB so previously seen Notes remain readable
 * offline. Degrades cleanly to a no-op when IndexedDB is unavailable or rejects writes.
 */
export function createIndexedDbPersister({
  dbName = QUERY_CACHE_DB_NAME,
  storeName = QUERY_CACHE_STORE_NAME,
  key = QUERY_CACHE_KEY,
}: IndexedDbPersisterOptions = {}): QueryCachePersister {
  const openDatabase = (): Promise<IDBDatabase | undefined> => {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
      try {
        const request = indexedDB.open(dbName, 1);
        request.addEventListener('upgradeneeded', () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(storeName)) {
            database.createObjectStore(storeName);
          }
        });
        request.addEventListener('success', () => {
          resolve(request.result);
        });
        request.addEventListener('error', () => {
          resolve(undefined);
        });
      } catch {
        resolve(undefined);
      }
    });
  };

  return {
    async persist(cache: PersistedQueryCache): Promise<void> {
      const database = await openDatabase();
      if (database === undefined) {
        return;
      }
      await new Promise<void>((resolve) => {
        const finish = () => {
          database.close();
          resolve();
        };
        try {
          const transaction = database.transaction(storeName, 'readwrite');
          transaction.objectStore(storeName).put(cache, key);
          transaction.addEventListener('complete', finish);
          transaction.addEventListener('error', finish);
          transaction.addEventListener('abort', finish);
        } catch {
          finish();
        }
      });
    },

    async restore(): Promise<PersistedQueryCache | undefined> {
      const database = await openDatabase();
      if (database === undefined) {
        return undefined;
      }
      const raw = await new Promise<unknown>((resolve) => {
        try {
          const transaction = database.transaction(storeName, 'readonly');
          const request = transaction.objectStore(storeName).get(key);
          request.addEventListener('success', () => {
            resolve(request.result);
          });
          request.addEventListener('error', () => {
            resolve(undefined);
          });
          const closeDb = () => {
            database.close();
          };
          transaction.addEventListener('complete', closeDb);
          transaction.addEventListener('error', closeDb);
          transaction.addEventListener('abort', closeDb);
        } catch {
          database.close();
          resolve(undefined);
        }
      });
      if (raw === undefined) {
        return undefined;
      }
      const parsed = persistedQueryCacheSchema.safeParse(raw);
      if (!parsed.success) {
        await this.remove();
        return undefined;
      }
      return parsePersistedQueryCache(parsed.data);
    },

    async remove(): Promise<void> {
      const database = await openDatabase();
      if (database === undefined) {
        return;
      }
      await new Promise<void>((resolve) => {
        const finish = () => {
          database.close();
          resolve();
        };
        try {
          const transaction = database.transaction(storeName, 'readwrite');
          transaction.objectStore(storeName).delete(key);
          transaction.addEventListener('complete', finish);
          transaction.addEventListener('error', finish);
          transaction.addEventListener('abort', finish);
        } catch {
          finish();
        }
      });
    },
  };
}

export interface AttachPersistenceOptions {
  readonly queryClient: QueryClient;
  readonly persister: QueryCachePersister;
  readonly maxAgeMs?: number;
  readonly buster?: string;
  readonly throttleMs?: number;
}

export interface QueryCachePersistence {
  /** Resolves to `true` once any valid persisted cache has been hydrated into `queryClient`. */
  readonly restored: Promise<boolean>;
  /** Writes the current cache snapshot to storage immediately. */
  readonly persistNow: () => Promise<void>;
  /** Removes the persisted cache from storage immediately. */
  readonly clear: () => Promise<void>;
  /** Unsubscribes cache listeners and window lifecycle handlers. */
  readonly dispose: () => void;
}

/**
 * Connects a `QueryClient` to a `QueryCachePersister`:
 * 1. Restores previously persisted queries without overwriting fresher in-memory (SSR) data.
 * 2. Persists successful queries on a short debounce and when the tab hides or unloads.
 * 3. Removes persisted storage immediately when `queryClient.clear()` empties the cache (sign-out / 401).
 */
export function attachQueryCachePersistence({
  queryClient,
  persister,
  maxAgeMs = QUERY_CACHE_MAX_AGE_MS,
  buster = QUERY_CACHE_BUSTER,
  throttleMs = DEFAULT_THROTTLE_MS,
}: AttachPersistenceOptions): QueryCachePersistence {
  let disposed = false;
  let readyToPersist = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writeQueue: Promise<void> = Promise.resolve();

  const enqueueWrite = (operation: () => Promise<void>): Promise<void> => {
    const next = writeQueue.then(operation, operation);
    writeQueue = next.catch(() => {});
    return next;
  };

  const cancelPendingWrite = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const persistNow = (): Promise<void> => {
    cancelPendingWrite();
    if (disposed) {
      return Promise.resolve();
    }
    return enqueueWrite(async () => {
      if (disposed) {
        return;
      }
      const snapshot = sanitizeDehydratedState(
        dehydrate(queryClient, {
          shouldDehydrateQuery: (query) => query.state.status === 'success',
          shouldDehydrateMutation: (mutation) => mutation.state.isPaused,
        }),
      );
      if (snapshot.queries.length === 0 && snapshot.mutations.length === 0) {
        await persister.remove();
        return;
      }
      await persister.persist({
        timestamp: Date.now(),
        buster,
        state: snapshot,
      });
    });
  };

  const schedulePersist = () => {
    if (disposed || !readyToPersist) {
      return;
    }
    const isCacheEmpty =
      queryClient.getQueryCache().getAll().length === 0 &&
      queryClient.getMutationCache().getAll().length === 0;
    if (isCacheEmpty) {
      cancelPendingWrite();
      void enqueueWrite(() => persister.remove());
      return;
    }
    if (timer !== undefined) {
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      void persistNow();
    }, throttleMs);
  };

  const unsubscribeQuery = queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'added' || event.type === 'removed' || event.type === 'updated') {
      schedulePersist();
    }
  });
  const unsubscribeMutation = queryClient.getMutationCache().subscribe((event) => {
    if (event.type === 'added' || event.type === 'removed' || event.type === 'updated') {
      if (!readyToPersist) {
        return;
      }
      // Flush mutation transitions immediately so merges and settlements never replay stale
      // paused mutations after a fast reload.
      void persistNow();
    }
  });

  const handlePageHide = () => {
    if (readyToPersist) {
      void persistNow();
    }
  };
  const handleVisibilityChange = () => {
    if (
      readyToPersist &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      void persistNow();
    }
  };

  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('pagehide', handlePageHide);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  const restored = (async (): Promise<boolean> => {
    const persisted = await persister.restore();
    if (disposed) {
      return false;
    }
    let hydrated = false;
    if (persisted !== undefined) {
      const isExpired = Date.now() - persisted.timestamp > maxAgeMs;
      const isBusterMismatch = persisted.buster !== buster;
      if (isExpired || isBusterMismatch) {
        await persister.remove();
      } else {
        hydrate(queryClient, persisted.state);
        hydrated = true;
        if (onlineManager.isOnline() && persisted.state.mutations.length > 0) {
          void queryClient.resumePausedMutations();
        }
      }
    }
    readyToPersist = true;
    // Persist immediately if SSR, early navigation, or restored paused mutations populated the cache.
    if (
      queryClient
        .getQueryCache()
        .getAll()
        .some((query) => query.state.status === 'success') ||
      queryClient
        .getMutationCache()
        .getAll()
        .some((mutation) => mutation.state.isPaused)
    ) {
      await persistNow();
    }
    return hydrated;
  })();

  return {
    restored,
    persistNow,
    clear: async () => {
      cancelPendingWrite();
      await enqueueWrite(() => persister.remove());
    },
    dispose: () => {
      disposed = true;
      cancelPendingWrite();
      unsubscribeQuery();
      unsubscribeMutation();
      if (typeof globalThis.removeEventListener === 'function') {
        globalThis.removeEventListener('pagehide', handlePageHide);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    },
  };
}

function safeClone(value: unknown): unknown {
  if (value === undefined) {
    return undefined;
  }
  return JSON.parse(JSON.stringify(value));
}

function sanitizeQuery(
  query: DehydratedState['queries'][number],
): DehydratedState['queries'][number] {
  const result: DehydratedState['queries'][number] = {
    queryHash: query.queryHash,
    queryKey: query.queryKey,
    dehydratedAt: query.dehydratedAt,
    state: {
      data: safeClone(query.state.data),
      dataUpdateCount: query.state.dataUpdateCount,
      dataUpdatedAt: query.state.dataUpdatedAt,
      error: null,
      errorUpdateCount: query.state.errorUpdateCount,
      errorUpdatedAt: query.state.errorUpdatedAt,
      fetchFailureCount: query.state.fetchFailureCount,
      fetchFailureReason: null,
      fetchMeta: query.state.fetchMeta,
      isInvalidated: query.state.isInvalidated,
      status: query.state.status,
      fetchStatus: 'idle',
    },
  };
  if (query.queryType !== undefined) {
    result.queryType = query.queryType;
  }
  if (query.meta !== undefined) {
    result.meta = query.meta;
  }
  return result;
}

function sanitizeMutation(
  mutation: DehydratedState['mutations'][number],
): DehydratedState['mutations'][number] {
  const result: DehydratedState['mutations'][number] = {
    state: {
      context: safeClone(mutation.state.context),
      data: safeClone(mutation.state.data),
      error: null,
      failureCount: mutation.state.failureCount,
      failureReason: null,
      isPaused: mutation.state.isPaused,
      status: mutation.state.status,
      variables: safeClone(mutation.state.variables),
      submittedAt: mutation.state.submittedAt,
    },
  };
  if (mutation.mutationKey !== undefined) {
    result.mutationKey = mutation.mutationKey;
  }
  if (mutation.meta !== undefined) {
    result.meta = mutation.meta;
  }
  if (mutation.scope !== undefined) {
    result.scope = mutation.scope;
  }
  return result;
}

/**
 * Strips non-serializable failure reasons (such as Error instances from a failed background
 * refetch while offline) so IndexedDB structured cloning never throws `DataCloneError`.
 */
function sanitizeDehydratedState(state: DehydratedState): DehydratedState {
  return {
    queries: state.queries.map(sanitizeQuery),
    mutations: state.mutations.map(sanitizeMutation),
  };
}
