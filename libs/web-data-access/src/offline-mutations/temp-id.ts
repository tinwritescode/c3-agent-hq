const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

/** Prefix for temporary local ids assigned to Unsynced Notes before the API creates them (ADR 0011). */
export const TEMPORARY_NOTE_ID_PREFIX = 'temp-';

/** Generates a temporary device-local id for an Unsynced Note (never sent to the API as a Note id). */
export function createTemporaryNoteId(): string {
  return `${TEMPORARY_NOTE_ID_PREFIX}${crypto.randomUUID()}`;
}

/** Returns `true` when `id` is a valid temporary local id for an Unsynced Note. */
export function isTemporaryNoteId(id: string): boolean {
  if (!id.startsWith(TEMPORARY_NOTE_ID_PREFIX)) {
    return false;
  }
  return UUID_PATTERN.test(id.slice(TEMPORARY_NOTE_ID_PREFIX.length));
}

/** Returns `true` when `id` is either a real API Note UUID or a valid temporary Unsynced Note id. */
export function isValidNoteRouteId(id: string): boolean {
  return UUID_PATTERN.test(id) || isTemporaryNoteId(id);
}
