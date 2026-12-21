import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { z } from 'zod';

import { createBroadcastChannel, type TabBroadcastChannel } from './broadcast-channel';

export const QUERY_CACHE_SYNC_CHANNEL = 'c3-query-cache-sync';

const keySchema = z.array(z.unknown());

const querySyncMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('query-updated'),
    senderId: z.string().min(1),
    queryHash: z.string().min(1),
    key: keySchema,
    data: z.unknown(),
    dataUpdatedAt: z.number(),
  }),
  z.object({
    type: z.literal('query-invalidated'),
    senderId: z.string().min(1),
    queryHash: z.string().min(1),
    key: keySchema,
  }),
  z.object({
    type: z.literal('query-removed'),
    senderId: z.string().min(1),
    queryHash: z.string().min(1),
    key: keySchema,
  }),
]);

export type QuerySyncMessage = z.infer<typeof querySyncMessageSchema>;

export interface AttachQueryCacheTabSyncOptions {
  readonly queryClient: QueryClient;
  readonly channelName?: string;
  readonly channel?: TabBroadcastChannel;
}

export interface QueryCacheTabSync {
  /** Stops publishing and applying cross-tab query messages (e.g. while signing out). */
  readonly pause: () => void;
  /** Resumes publishing and applying cross-tab query messages after a pause. */
  readonly resume: () => void;
  /** Stops listening to local cache events and remote messages, and closes owned channels. */
  readonly dispose: () => void;
}

function applyRemoteUpdate(
  queryClient: QueryClient,
  queryHash: string,
  queryKey: QueryKey,
  data: unknown,
  dataUpdatedAt: number,
  withRemoteGuard: (run: () => void) => void,
): void {
  const existing = queryClient.getQueryCache().get(queryHash);
  if (existing !== undefined && existing.state.dataUpdatedAt > dataUpdatedAt) {
    return;
  }
  withRemoteGuard(() => {
    queryClient.setQueryData(queryKey, data, { updatedAt: dataUpdatedAt });
  });
}

function applyRemoteInvalidation(
  queryClient: QueryClient,
  queryKey: QueryKey,
  withRemoteGuard: (run: () => void) => void,
): void {
  withRemoteGuard(() => {
    void queryClient.invalidateQueries({ queryKey, exact: true });
  });
}

function applyRemoteRemoval(
  queryClient: QueryClient,
  queryHash: string,
  queryKey: QueryKey,
  withRemoteGuard: (run: () => void) => void,
): void {
  const existing = queryClient.getQueryCache().get(queryHash);
  if (existing === undefined) {
    return;
  }
  withRemoteGuard(() => {
    if (existing.getObserversCount() === 0) {
      queryClient.getQueryCache().remove(existing);
    } else {
      void queryClient.invalidateQueries({ queryKey, exact: true });
    }
  });
}

/**
 * Synchronizes TanStack Query cache updates, invalidations, and removals across same-origin tabs
 * over `BroadcastChannel`. Validates every incoming message with Zod, suppresses echo loops while
 * applying remote changes, and never overwrites strictly fresher local data.
 */
export function attachQueryCacheTabSync({
  queryClient,
  channelName = QUERY_CACHE_SYNC_CHANNEL,
  channel,
}: AttachQueryCacheTabSyncOptions): QueryCacheTabSync {
  const senderId = crypto.randomUUID();
  const ownsChannel = channel === undefined;
  const activeChannel = channel ?? createBroadcastChannel(channelName);

  let disposed = false;
  let paused = false;
  let applyingRemoteDepth = 0;

  const withRemoteGuard = (run: () => void): void => {
    applyingRemoteDepth += 1;
    try {
      run();
    } finally {
      applyingRemoteDepth -= 1;
    }
  };

  const unsubscribeCache = queryClient.getQueryCache().subscribe((event) => {
    if (disposed || paused || applyingRemoteDepth > 0) {
      return;
    }

    const parsedKey = keySchema.safeParse(event.query.queryKey);
    if (!parsedKey.success) {
      return;
    }

    if (event.type === 'updated') {
      if (event.action.type === 'success' && event.query.state.status === 'success') {
        const message: QuerySyncMessage = {
          type: 'query-updated',
          senderId,
          queryHash: event.query.queryHash,
          key: parsedKey.data,
          data: event.query.state.data,
          dataUpdatedAt: event.query.state.dataUpdatedAt,
        };
        activeChannel.publish(message);
      } else if (event.action.type === 'invalidate') {
        const message: QuerySyncMessage = {
          type: 'query-invalidated',
          senderId,
          queryHash: event.query.queryHash,
          key: parsedKey.data,
        };
        activeChannel.publish(message);
      }
      return;
    }

    if (event.type === 'removed') {
      const message: QuerySyncMessage = {
        type: 'query-removed',
        senderId,
        queryHash: event.query.queryHash,
        key: parsedKey.data,
      };
      activeChannel.publish(message);
    }
  });

  const unsubscribeChannel = activeChannel.subscribe((raw) => {
    if (disposed || paused) {
      return;
    }
    const parsed = querySyncMessageSchema.safeParse(raw);
    if (!parsed.success) {
      return;
    }
    const message = parsed.data;
    if (message.senderId === senderId) {
      return;
    }

    switch (message.type) {
      case 'query-updated':
        applyRemoteUpdate(
          queryClient,
          message.queryHash,
          message.key,
          message.data,
          message.dataUpdatedAt,
          withRemoteGuard,
        );
        return;
      case 'query-invalidated':
        applyRemoteInvalidation(queryClient, message.key, withRemoteGuard);
        return;
      case 'query-removed':
        applyRemoteRemoval(queryClient, message.queryHash, message.key, withRemoteGuard);
        return;
      default: {
        const _exhaustive: never = message;
        throw new Error(`unhandled query sync message: ${String(_exhaustive)}`);
      }
    }
  });

  return {
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
    },
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      unsubscribeCache();
      unsubscribeChannel();
      if (ownsChannel) {
        activeChannel.close();
      }
    },
  };
}
