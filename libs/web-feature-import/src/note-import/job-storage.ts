import { zGetNoteImportJobPath } from '@c3/api-contract/zod';
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'c3:note-import-job-id';
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Reads the last tracked Note Import Job id from localStorage, returning null if absent or invalid. */
export function readStoredImportJobId(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      return null;
    }
    const parsed = zGetNoteImportJobPath.shape.id.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Persists the active Note Import Job id so returning to the page resumes tracking it. */
export function saveStoredImportJobId(id: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts.
  }
  notifyListeners();
}

/** Clears the stored Note Import Job id. */
export function clearStoredImportJobId(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage failures when clearing.
  }
  notifyListeners();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === 'undefined') {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent): void => {
    if (event.key === null || event.key === STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function getServerSnapshot(): null {
  return null;
}

/** SSR-safe hook returning the stored Note Import Job id after hydration. */
export function useStoredImportJobId(): string | null {
  return useSyncExternalStore(subscribe, readStoredImportJobId, getServerSnapshot);
}
