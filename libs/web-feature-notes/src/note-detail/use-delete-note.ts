import {
  DELETE_NOTE_MUTATION_KEY,
  type DeleteNoteMutationVariables,
} from '@c3/web-data-access/offline-sync';
import { useMutation } from '@tanstack/react-query';

export type DeleteNoteVariables = DeleteNoteMutationVariables;

/**
 * Deletes a Note and removes it optimistically from cached Note lists. Pauses while offline and
 * resumes in FIFO order when back online, treating `404 Not Found` as idempotent success.
 */
export function useDeleteNote() {
  return useMutation<void, Error, DeleteNoteVariables>({
    mutationKey: DELETE_NOTE_MUTATION_KEY,
  });
}
