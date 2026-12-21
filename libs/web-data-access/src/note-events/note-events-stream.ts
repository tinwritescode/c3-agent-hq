import { type NoteEventDto, streamNoteEvents } from '@c3/api-contract';
import { zNoteEventDto } from '@c3/api-contract/zod';
import { onlineManager } from '@tanstack/react-query';
import type { z } from 'zod';

import type { ApiClient } from '../api-client';
import { retryAfterMs } from '../errors/retry-after';

function toNoteEventDto(parsed: z.infer<typeof zNoteEventDto>): NoteEventDto {
  if (parsed.type === 'import.finished') {
    const { error_message, ...restJob } = parsed.job;
    return {
      type: 'import.finished',
      job: error_message === undefined ? restJob : { ...restJob, error_message },
    };
  }
  return parsed;
}

const DEFAULT_BASE_RECONNECT_MS = 500;
const DEFAULT_MAX_RECONNECT_MS = 15_000;

export interface NoteEventsStreamOptions {
  readonly client: ApiClient;
  readonly onEvent: (event: NoteEventDto) => void;
  readonly onReconnect: () => void;
  readonly onConnected?: () => void;
  readonly baseReconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function waitUntilOnline(signal: AbortSignal): Promise<void> {
  if (signal.aborted || onlineManager.isOnline()) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onAbort = (): void => {
      unsubscribe();
      resolve();
    };
    const unsubscribe = onlineManager.subscribe((isOnline) => {
      if (isOnline) {
        signal.removeEventListener('abort', onAbort);
        unsubscribe();
        resolve();
      }
    });
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Opens an authenticated Server-Sent Events subscription to `/api/v1/notes/events`
 * through the generated `@c3/api-contract` SDK, reconnects with exponential backoff
 * after drops, and invokes `onReconnect` on every reconnection so the caller invalidates
 * cached queries (no server-side replay store).
 */
export function connectNoteEventsStream({
  client,
  onEvent,
  onReconnect,
  onConnected,
  baseReconnectDelayMs = DEFAULT_BASE_RECONNECT_MS,
  maxReconnectDelayMs = DEFAULT_MAX_RECONNECT_MS,
}: NoteEventsStreamOptions): () => void {
  const lifecycleController = new AbortController();
  let activeAttemptController: AbortController | undefined;

  const abortAttempt = (): void => {
    activeAttemptController?.abort();
  };

  // Abort an idle stream immediately when the browser transitions offline so we wait
  // cleanly for `online` instead of hanging until TCP timeout.
  const unsubscribeOnline = onlineManager.subscribe((isOnline) => {
    if (!isOnline) {
      abortAttempt();
    }
  });

  const run = async (): Promise<void> => {
    let hasConnectedBefore = false;
    let consecutiveFailures = 0;

    while (!lifecycleController.signal.aborted) {
      if (!onlineManager.isOnline()) {
        await waitUntilOnline(lifecycleController.signal);
        if (lifecycleController.signal.aborted) {
          break;
        }
      }

      const attemptController = new AbortController();
      activeAttemptController = attemptController;
      const onLifecycleAbort = (): void => {
        attemptController.abort();
      };
      lifecycleController.signal.addEventListener('abort', onLifecycleAbort, { once: true });

      let stopReconnecting = false;
      let retryAfterDelayMs: number | undefined;
      let connectedThisAttempt = false;

      const baseFetch = client.getConfig().fetch ?? globalThis.fetch;
      const observedFetch: typeof fetch = Object.assign(
        async (
          input: Parameters<typeof fetch>[0],
          init?: Parameters<typeof fetch>[1],
        ): Promise<Response> => {
          const requestHeaders =
            input instanceof Request ? input.headers : new Headers(init?.headers);
          if (client.getConfig().auth !== undefined && !requestHeaders.has('authorization')) {
            stopReconnecting = true;
            return new Response(null, { status: 401 });
          }
          const response = await baseFetch(input, init);
          const contentType = response.headers.get('content-type') ?? '';
          if (response.ok && contentType.includes('text/event-stream')) {
            connectedThisAttempt = true;
            consecutiveFailures = 0;
            if (hasConnectedBefore) {
              onReconnect();
            } else {
              hasConnectedBefore = true;
            }
            onConnected?.();
          } else if (response.status === 401 || response.status === 403) {
            stopReconnecting = true;
          } else if (response.status === 429) {
            retryAfterDelayMs = retryAfterMs(response);
          }
          return response;
        },
        baseFetch,
      );

      try {
        const { stream } = await streamNoteEvents({
          client,
          signal: attemptController.signal,
          fetch: observedFetch,
          // Let this loop own backoff, offline pausing, 401/403 stop, and reconnect invalidation.
          sseMaxRetryAttempts: 1,
          headers: { Accept: 'text/event-stream' },
        });

        for await (const rawEvent of stream) {
          if (lifecycleController.signal.aborted) {
            break;
          }
          const parsed = zNoteEventDto.safeParse(rawEvent);
          if (parsed.success) {
            onEvent(toNoteEventDto(parsed.data));
          }
        }
      } catch {
        // Network drops and aborts are handled by the reconnect loop below.
      } finally {
        lifecycleController.signal.removeEventListener('abort', onLifecycleAbort);
        if (activeAttemptController === attemptController) {
          activeAttemptController = undefined;
        }
      }

      if (lifecycleController.signal.aborted || stopReconnecting) {
        break;
      }

      if (!onlineManager.isOnline()) {
        await waitUntilOnline(lifecycleController.signal);
        continue;
      }

      if (!connectedThisAttempt) {
        consecutiveFailures += 1;
      }
      const backoffMs =
        retryAfterDelayMs ??
        Math.min(
          baseReconnectDelayMs * 2 ** Math.max(0, consecutiveFailures - 1),
          maxReconnectDelayMs,
        );
      await waitAbortable(backoffMs, lifecycleController.signal);
    }
  };

  void run();

  return () => {
    unsubscribeOnline();
    lifecycleController.abort();
    abortAttempt();
  };
}
