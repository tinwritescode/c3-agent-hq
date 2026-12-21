import type { NoteEventDto } from '@c3/api-contract';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, use, useEffect, useRef, useState } from 'react';

import { useApiClient } from '../api-client';

export type NoteEventListener = (event: NoteEventDto) => void;

interface NoteEventsBus {
  readonly subscribe: (listener: NoteEventListener) => () => void;
}

const NoteEventsContext = createContext<NoteEventsBus | undefined>(undefined);

export interface NoteEventsProviderProps {
  readonly children: ReactNode;
  readonly baseReconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
}

/**
 * Maintains one authenticated SSE Note Events subscription per signed-in tab,
 * updates cached queries in place, invalidates cached queries after reconnecting,
 * and exposes `useNoteEventListener` for views that react to live events.
 * Loads the SSE stream client and Zod event validator lazily on mount so initial
 * route bundles stay within budget.
 */
export function NoteEventsProvider({
  children,
  baseReconnectDelayMs,
  maxReconnectDelayMs,
}: NoteEventsProviderProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const listenersRef = useRef(new Set<NoteEventListener>());

  const [bus] = useState<NoteEventsBus>(() => ({
    subscribe: (listener) => {
      listenersRef.current.add(listener);
      return () => {
        listenersRef.current.delete(listener);
      };
    },
  }));

  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;

    const connect = async (): Promise<void> => {
      const { startNoteEvents } = await import('./start-note-events');
      if (disposed) {
        return;
      }
      stop = startNoteEvents({
        client,
        queryClient,
        ...(baseReconnectDelayMs === undefined ? {} : { baseReconnectDelayMs }),
        ...(maxReconnectDelayMs === undefined ? {} : { maxReconnectDelayMs }),
        onEvent: (event) => {
          for (const listener of Array.from(listenersRef.current)) {
            listener(event);
          }
        },
      });
    };

    void connect();

    return () => {
      disposed = true;
      stop?.();
    };
  }, [baseReconnectDelayMs, client, maxReconnectDelayMs, queryClient]);

  return <NoteEventsContext value={bus}>{children}</NoteEventsContext>;
}

/**
 * Subscribes a component to live Note Events delivered by the nearest `NoteEventsProvider`.
 * Safe when rendered outside a provider (e.g. isolated component tests).
 */
export function useNoteEventListener(listener: NoteEventListener): void {
  const bus = use(NoteEventsContext);
  const listenerRef = useRef(listener);

  useEffect(() => {
    listenerRef.current = listener;
  }, [listener]);

  useEffect(() => {
    if (bus === undefined) {
      return undefined;
    }
    return bus.subscribe((event) => {
      listenerRef.current(event);
    });
  }, [bus]);
}
