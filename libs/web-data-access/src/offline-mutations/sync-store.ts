import type { QueryClient } from '@tanstack/react-query';

import type { OfflineNoteResolution, PreservedOfflineDraft } from './types';

export interface OfflineSyncState {
  readonly syncedNoteIds: ReadonlyMap<string, string>;
  readonly resolutions: ReadonlyMap<string, OfflineNoteResolution>;
  readonly claimedNoteIds: ReadonlyMap<string, number>;
  readonly preservedDrafts: ReadonlyMap<string, PreservedOfflineDraft>;
  readonly pendingUpdateIds: ReadonlySet<string>;
}

export interface OfflineSyncStore {
  getState(): OfflineSyncState;
  subscribe(listener: () => void): () => void;
  recordSyncedNote(tempId: string, realId: string): void;
  enqueueResolution(resolution: OfflineNoteResolution): void;
  clearResolution(noteId: string): void;
  claimNoteView(noteId: string): () => void;
  setPreservedDraft(noteId: string, draft: PreservedOfflineDraft): void;
  consumePreservedDraft(noteId: string): PreservedOfflineDraft | undefined;
  setPendingUpdateIds(ids: ReadonlySet<string>): void;
  clear(): void;
}

const stores = new WeakMap<QueryClient, OfflineSyncStore>();

function createOfflineSyncStore(): OfflineSyncStore {
  let state: OfflineSyncState = {
    syncedNoteIds: new Map(),
    resolutions: new Map(),
    claimedNoteIds: new Map(),
    preservedDrafts: new Map(),
    pendingUpdateIds: new Set(),
  };
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    recordSyncedNote: (tempId, realId) => {
      const next = new Map(state.syncedNoteIds);
      next.set(tempId, realId);
      state = { ...state, syncedNoteIds: next };
      emit();
    },
    enqueueResolution: (resolution) => {
      const next = new Map(state.resolutions);
      next.set(resolution.noteId, resolution);
      state = { ...state, resolutions: next };
      emit();
    },
    clearResolution: (noteId) => {
      if (!state.resolutions.has(noteId)) {
        return;
      }
      const next = new Map(state.resolutions);
      next.delete(noteId);
      state = { ...state, resolutions: next };
      emit();
    },
    claimNoteView: (noteId) => {
      const next = new Map(state.claimedNoteIds);
      next.set(noteId, (next.get(noteId) ?? 0) + 1);
      state = { ...state, claimedNoteIds: next };
      emit();

      return () => {
        const currentCount = state.claimedNoteIds.get(noteId) ?? 0;
        const updated = new Map(state.claimedNoteIds);
        if (currentCount <= 1) {
          updated.delete(noteId);
        } else {
          updated.set(noteId, currentCount - 1);
        }
        state = { ...state, claimedNoteIds: updated };
        emit();
      };
    },
    setPreservedDraft: (noteId, draft) => {
      const next = new Map(state.preservedDrafts);
      next.set(noteId, draft);
      state = { ...state, preservedDrafts: next };
      emit();
    },
    consumePreservedDraft: (noteId) => {
      const draft = state.preservedDrafts.get(noteId);
      if (draft === undefined) {
        return undefined;
      }
      const next = new Map(state.preservedDrafts);
      next.delete(noteId);
      state = { ...state, preservedDrafts: next };
      emit();
      return draft;
    },
    setPendingUpdateIds: (ids) => {
      if (setsEqual(state.pendingUpdateIds, ids)) {
        return;
      }
      state = { ...state, pendingUpdateIds: new Set(ids) };
      emit();
    },
    clear: () => {
      if (
        state.syncedNoteIds.size === 0 &&
        state.resolutions.size === 0 &&
        state.preservedDrafts.size === 0 &&
        state.pendingUpdateIds.size === 0
      ) {
        return;
      }
      state = {
        ...state,
        syncedNoteIds: new Map(),
        resolutions: new Map(),
        preservedDrafts: new Map(),
        pendingUpdateIds: new Set(),
      };
      emit();
    },
  };
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const item of a) {
    if (!b.has(item)) {
      return false;
    }
  }
  return true;
}

export function getOfflineSyncStore(queryClient: QueryClient): OfflineSyncStore {
  let store = stores.get(queryClient);
  if (store === undefined) {
    store = createOfflineSyncStore();
    stores.set(queryClient, store);
  }
  return store;
}

/** Records that an Unsynced Note's temporary id has been replaced by the API's real UUID. */
export function recordSyncedNoteId(queryClient: QueryClient, tempId: string, realId: string): void {
  getOfflineSyncStore(queryClient).recordSyncedNote(tempId, realId);
}

/** Returns the real UUID if `tempId` has finished syncing, or `undefined` if still unsynced. */
export function getSyncedNoteId(queryClient: QueryClient, tempId: string): string | undefined {
  return getOfflineSyncStore(queryClient).getState().syncedNoteIds.get(tempId);
}

/** Queues an Edit Conflict or deleted-elsewhere resolution surfaced by a resumed offline edit. */
export function enqueueOfflineNoteResolution(
  queryClient: QueryClient,
  resolution: OfflineNoteResolution,
): void {
  getOfflineSyncStore(queryClient).enqueueResolution(resolution);
}

/** Clears a pending offline resolution once the Owner resolves or dismisses it. */
export function clearOfflineNoteResolution(queryClient: QueryClient, noteId: string): void {
  getOfflineSyncStore(queryClient).clearResolution(noteId);
}

/** Marks a Note detail view as active so a global conflict host does not duplicate its dialog. */
export function claimOfflineNoteView(queryClient: QueryClient, noteId: string): () => void {
  return getOfflineSyncStore(queryClient).claimNoteView(noteId);
}

/** Hands off a preserved Draft from a global conflict dialog to the Note editor after navigation. */
export function setPreservedOfflineDraft(
  queryClient: QueryClient,
  noteId: string,
  draft: PreservedOfflineDraft,
): void {
  getOfflineSyncStore(queryClient).setPreservedDraft(noteId, draft);
}

/** Reads and removes any handed-off preserved Draft for `noteId`. */
export function consumePreservedOfflineDraft(
  queryClient: QueryClient,
  noteId: string,
): PreservedOfflineDraft | undefined {
  return getOfflineSyncStore(queryClient).consumePreservedDraft(noteId);
}

/** Updates the reactive set of synced Note ids with paused offline updates. */
export function setPendingOfflineUpdateIds(
  queryClient: QueryClient,
  ids: ReadonlySet<string>,
): void {
  getOfflineSyncStore(queryClient).setPendingUpdateIds(ids);
}

/** Wipes all offline sync state for `queryClient` (for example on sign-out or 401). */
export function clearOfflineSyncStore(queryClient: QueryClient): void {
  getOfflineSyncStore(queryClient).clear();
}
