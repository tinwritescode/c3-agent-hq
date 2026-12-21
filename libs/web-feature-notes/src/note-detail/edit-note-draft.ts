import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { z } from 'zod';

const editNoteDraftSchema = z.object({
  title: z.string(),
  body: z.string(),
  baseVersion: z.number().int().positive(),
});

export type EditNoteDraft = z.infer<typeof editNoteDraftSchema>;

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Storage key for an unsaved Draft of an existing Note on this device. */
export function editNoteDraftKey(noteId: string): string {
  return `c3:note-draft:note:${noteId}`;
}

/** Formats a Note Version as its RFC 9110 strong ETag for `If-Match` (e.g. `"1"`). */
export function formatNoteEtag(version: number): string {
  return `"${version}"`;
}

function readRawEditNoteDraft(noteId: string): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage.getItem(editNoteDraftKey(noteId));
  } catch {
    return null;
  }
}

function parseEditNoteDraft(raw: string | null): EditNoteDraft | undefined {
  if (raw === null) {
    return undefined;
  }
  try {
    const parsed = editNoteDraftSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a persisted edit Draft from localStorage, returning `undefined` on the server or when corrupt. */
export function loadEditNoteDraft(noteId: string): EditNoteDraft | undefined {
  const raw = readRawEditNoteDraft(noteId);
  if (raw === null) {
    return undefined;
  }
  const parsed = parseEditNoteDraft(raw);
  if (parsed === undefined) {
    clearEditNoteDraft(noteId);
  }
  return parsed;
}

/** Persists an unsaved edit Draft to localStorage so it survives navigation and reloads. */
export function saveEditNoteDraft(noteId: string, draft: EditNoteDraft): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(editNoteDraftKey(noteId), JSON.stringify(draft));
  } catch {
    // Storage may be unavailable or full (for example, private browsing); keep editing in memory.
  }
  notifyListeners();
}

/** Removes any saved edit Draft for `noteId`. */
export function clearEditNoteDraft(noteId: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(editNoteDraftKey(noteId));
  } catch {
    // Ignore storage access errors.
  }
  notifyListeners();
}

/** Moves any unsaved edit Draft from an Unsynced Note's temporary id to its real API id. */
export function migrateEditNoteDraft(fromNoteId: string, toNoteId: string): void {
  if (fromNoteId === toNoteId) {
    return;
  }
  const existing = loadEditNoteDraft(fromNoteId);
  if (existing === undefined) {
    return;
  }
  saveEditNoteDraft(toNoteId, existing);
  clearEditNoteDraft(fromNoteId);
}

function getServerSnapshot(): null {
  return null;
}

/** SSR-safe hook returning any persisted edit Draft for `noteId` after hydration. */
export function useStoredEditNoteDraft(noteId: string): EditNoteDraft | undefined {
  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      listeners.add(listener);
      if (typeof window === 'undefined') {
        return () => {
          listeners.delete(listener);
        };
      }
      const key = editNoteDraftKey(noteId);
      const onStorage = (event: StorageEvent): void => {
        if (event.key === null || event.key === key) {
          listener();
        }
      };
      window.addEventListener('storage', onStorage);
      return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', onStorage);
      };
    },
    [noteId],
  );

  const getSnapshot = useCallback(() => readRawEditNoteDraft(noteId), [noteId]);
  const raw = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  return useMemo(() => parseEditNoteDraft(raw), [raw]);
}
