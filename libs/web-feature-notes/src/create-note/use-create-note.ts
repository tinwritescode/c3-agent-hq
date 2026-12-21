import type { NoteResponseDto } from '@c3/api-contract';
import {
  CREATE_NOTE_MUTATION_KEY,
  type CreateNoteMutationVariables,
} from '@c3/web-data-access/offline-sync';
import { useMutation } from '@tanstack/react-query';

/**
 * Creates a Note with an `Idempotency-Key`, inserting an Unsynced Note with a temporary id into
 * cached Note lists and detail queries. Pauses while offline and resumes in FIFO order when back
 * online, reusing the exact same `Idempotency-Key`.
 */
export function useCreateNote() {
  return useMutation<NoteResponseDto, Error, CreateNoteMutationVariables>({
    mutationKey: CREATE_NOTE_MUTATION_KEY,
  });
}
