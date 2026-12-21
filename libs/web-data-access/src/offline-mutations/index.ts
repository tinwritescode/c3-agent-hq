export {
  cancelPendingCreate,
  cancelPendingUpdatesForNote,
  mergeEditIntoPendingCreate,
  mergeEditIntoPendingUpdate,
  type MergePendingCreateInput,
  type MergePendingUpdateInput,
  registerOfflineNoteMutations,
} from './mutation-defaults';
export {
  type NoteListCache,
  prependNoteToList,
  removeNoteFromList,
  replaceOptimisticNoteInList,
  updateNoteInList,
} from './note-cache';
export {
  useOfflineNoteResolution,
  usePendingOfflineUpdateIds,
  useSyncedNoteId,
  useUnclaimedOfflineResolution,
} from './sync-hooks';
export {
  claimOfflineNoteView,
  clearOfflineNoteResolution,
  clearOfflineSyncStore,
  consumePreservedOfflineDraft,
  enqueueOfflineNoteResolution,
  getSyncedNoteId,
  recordSyncedNoteId,
  setPreservedOfflineDraft,
} from './sync-store';
export {
  createTemporaryNoteId,
  isTemporaryNoteId,
  isValidNoteRouteId,
  TEMPORARY_NOTE_ID_PREFIX,
} from './temp-id';
export {
  CREATE_NOTE_MUTATION_KEY,
  type CreateNoteMutationVariables,
  DELETE_NOTE_MUTATION_KEY,
  type DeleteNoteMutationVariables,
  OFFLINE_NOTE_MUTATION_SCOPE,
  type OfflineNoteResolution,
  type PreservedOfflineDraft,
  UPDATE_NOTE_MUTATION_KEY,
  type UpdateNoteMutationVariables,
} from './types';
