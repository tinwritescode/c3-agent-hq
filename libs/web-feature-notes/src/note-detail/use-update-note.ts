import type { NoteResponseDto } from '@c3/api-contract';
import {
  UPDATE_NOTE_MUTATION_KEY,
  type UpdateNoteMutationVariables,
} from '@c3/web-data-access/offline-sync';
import { useMutation } from '@tanstack/react-query';

export type UpdateNoteVariables = UpdateNoteMutationVariables;

/**
 * Updates a Note with a mandatory `If-Match` header, applying optimistic cache updates across
 * the detail view and Note lists. Pauses while offline and replays with the Note Version it
 * started from once back online, surfacing 412/409 conflicts through the Edit Conflict dialog.
 */
export function useUpdateNote() {
  return useMutation<NoteResponseDto, Error, UpdateNoteVariables>({
    mutationKey: UPDATE_NOTE_MUTATION_KEY,
  });
}
