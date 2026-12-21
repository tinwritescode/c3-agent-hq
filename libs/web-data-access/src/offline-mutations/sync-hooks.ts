import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

import { getOfflineSyncStore } from './sync-store';
import type { OfflineNoteResolution } from './types';

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function getUndefinedSnapshot(): undefined {
  return undefined;
}

function getEmptySetSnapshot(): ReadonlySet<string> {
  return EMPTY_STRING_SET;
}

/** Subscribes to the real API UUID assigned once an Unsynced Note finishes syncing. */
export function useSyncedNoteId(tempId: string): string | undefined {
  const queryClient = useQueryClient();
  const store = getOfflineSyncStore(queryClient);
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(
    () => store.getState().syncedNoteIds.get(tempId),
    [store, tempId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getUndefinedSnapshot);
}

/** Subscribes to any unresolved offline edit conflict or deleted-elsewhere event for `noteId`. */
export function useOfflineNoteResolution(noteId: string): OfflineNoteResolution | undefined {
  const queryClient = useQueryClient();
  const store = getOfflineSyncStore(queryClient);
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => store.getState().resolutions.get(noteId), [store, noteId]);
  return useSyncExternalStore(subscribe, getSnapshot, getUndefinedSnapshot);
}

/** Subscribes to the first unresolved offline conflict whose Note detail view is not currently mounted. */
export function useUnclaimedOfflineResolution(): OfflineNoteResolution | undefined {
  const queryClient = useQueryClient();
  const store = getOfflineSyncStore(queryClient);
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => {
    const { resolutions, claimedNoteIds } = store.getState();
    for (const resolution of resolutions.values()) {
      if ((claimedNoteIds.get(resolution.noteId) ?? 0) === 0) {
        return resolution;
      }
    }
    return undefined;
  }, [store]);
  return useSyncExternalStore(subscribe, getSnapshot, getUndefinedSnapshot);
}

/** Returns the set of synced Note ids that currently have a paused/pending offline update. */
export function usePendingOfflineUpdateIds(): ReadonlySet<string> {
  const queryClient = useQueryClient();
  const store = getOfflineSyncStore(queryClient);
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(() => store.getState().pendingUpdateIds, [store]);
  return useSyncExternalStore(subscribe, getSnapshot, getEmptySetSnapshot);
}
