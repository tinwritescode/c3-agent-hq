export interface NoteRow {
  readonly id: string;
  readonly created_at: string;
}

export const noteKey = { queryKey: ['notes', 'list'] };

export const loadNotes = async (): Promise<Response> => fetch('/api/v1/notes');
