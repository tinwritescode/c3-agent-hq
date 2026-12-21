/** Shared TanStack Query mutation scope so queued offline Note mutations replay strictly in FIFO order. */
export const OFFLINE_NOTE_MUTATION_SCOPE = { id: 'c3-notes-offline' } as const;

export const CREATE_NOTE_MUTATION_KEY = ['c3', 'notes', 'create'] as const;
export const UPDATE_NOTE_MUTATION_KEY = ['c3', 'notes', 'update'] as const;
export const DELETE_NOTE_MUTATION_KEY = ['c3', 'notes', 'delete'] as const;

export interface CreateNoteMutationVariables {
  readonly tempId: string;
  readonly title: string;
  readonly body: string;
  readonly idempotencyKey: string;
  readonly createdAt: string;
  /** `true` when queued while offline so rollback/conflict behavior stays queue-safe. */
  readonly queuedOffline?: boolean;
  /** `true` when an Unsynced Note was deleted before its create mutation synced. */
  readonly cancelled?: boolean;
}

export interface UpdateNoteMutationVariables {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** Note Version the edit started from (preserved across offline queueing and conflict resolution). */
  readonly baseVersion: number;
  /** Required RFC 9110 `If-Match` precondition: strong ETag (e.g. `"1"`) or `"*"` after Overwrite confirmation. */
  readonly ifMatch: string;
  /** `true` when queued while offline so 412/409/404 responses surface through the conflict store. */
  readonly queuedOffline?: boolean;
  /** `true` when the Note was deleted offline before this queued update synced. */
  readonly cancelled?: boolean;
}

export interface DeleteNoteMutationVariables {
  readonly id: string;
  /** `true` when queued while offline. */
  readonly queuedOffline?: boolean;
}

export interface OfflineNoteResolution {
  readonly kind: 'conflict' | 'deleted-elsewhere';
  readonly noteId: string;
  readonly title: string;
  readonly body: string;
  readonly baseVersion: number;
}

export interface PreservedOfflineDraft {
  readonly title: string;
  readonly body: string;
  readonly fromVersion: number;
}
