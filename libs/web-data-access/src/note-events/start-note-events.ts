import type { NoteEventDto } from '@c3/api-contract';
import type { QueryClient } from '@tanstack/react-query';

import type { ApiClient } from '../api-client';

import { applyNoteEvent } from './apply-note-event';
import { connectNoteEventsStream } from './note-events-stream';

export interface StartNoteEventsOptions {
  readonly client: ApiClient;
  readonly queryClient: QueryClient;
  readonly onEvent?: (event: NoteEventDto) => void;
  readonly baseReconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
}

/**
 * Starts the live SSE Note Events stream, applies events to cached queries,
 * forwards them to view listeners, and invalidates cached queries on reconnect.
 */
export function startNoteEvents({
  client,
  queryClient,
  onEvent,
  baseReconnectDelayMs,
  maxReconnectDelayMs,
}: StartNoteEventsOptions): () => void {
  return connectNoteEventsStream({
    client,
    ...(baseReconnectDelayMs === undefined ? {} : { baseReconnectDelayMs }),
    ...(maxReconnectDelayMs === undefined ? {} : { maxReconnectDelayMs }),
    onEvent: (event) => {
      applyNoteEvent(queryClient, client, event);
      onEvent?.(event);
    },
    onReconnect: () => {
      // No server-side replay store: catch up by invalidating cached queries on reconnect.
      void queryClient.invalidateQueries();
    },
  });
}
