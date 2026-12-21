import { z } from 'zod';

/** Storage key for an unsaved new-Note Draft on this device. */
export const NEW_NOTE_DRAFT_KEY = 'c3:note-draft:new';

const noteDraftSchema = z.object({
  title: z.string(),
  body: z.string(),
  idempotencyKey: z.string().min(1),
});

export type NoteDraft = z.infer<typeof noteDraftSchema>;

/** Counts Unicode code points (matching the API and `maxCodePoints`), not UTF-16 code units. */
export function codePointLength(value: string): number {
  return Array.from(value).length;
}

/** Reads a persisted Draft from localStorage, returning `undefined` on the server or when corrupt. */
export function loadNoteDraft(storageKey: string): NoteDraft | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null) {
      return undefined;
    }
    const parsed = noteDraftSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      window.localStorage.removeItem(storageKey);
      return undefined;
    }
    return parsed.data;
  } catch {
    return undefined;
  }
}

/** Persists a non-empty Draft to localStorage, or removes the entry once both fields are blank. */
export function saveNoteDraft(storageKey: string, draft: NoteDraft): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (draft.title === '' && draft.body === '') {
      window.localStorage.removeItem(storageKey);
      return;
    }
    window.localStorage.setItem(storageKey, JSON.stringify(draft));
  } catch {
    // Storage may be unavailable or full (for example, private browsing); keep editing in memory.
  }
}

/** Removes any saved Draft for `storageKey`. */
export function clearNoteDraft(storageKey: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage access errors.
  }
}
