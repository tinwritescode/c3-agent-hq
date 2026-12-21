import { createNote, type CreateNoteDto, type NoteResponseDto } from '@c3/api-contract';

import type { Owner } from './owner';

/** Creates Notes through the API, in order: the last one is the newest. */
export async function seedNotes(
  owner: Owner,
  notes: readonly CreateNoteDto[],
): Promise<NoteResponseDto[]> {
  const created: NoteResponseDto[] = [];
  for (const body of notes) {
    const { data } = await createNote({ client: owner.api, body, throwOnError: true });
    created.push(data);
  }
  return created;
}
