import {
  type ListNotesQuery,
  type Note,
  NoteConflictError,
  type NoteId,
  NoteNotFoundError,
  type OperationCancellation,
  type OwnerId,
  RequestAbortedError,
  type UpdateNoteInput,
} from './note.model';

export interface CreateNoteRecordParams extends OperationCancellation {
  readonly note: Note;
}

export interface GetNoteByIdParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly id: NoteId;
}

export interface ListNotesParams extends OperationCancellation {
  readonly query: ListNotesQuery;
}

export interface UpdateNoteRecordParams extends OperationCancellation {
  readonly input: UpdateNoteInput;
  readonly updatedAt: Date;
}

export interface DeleteNoteRecordParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly id: NoteId;
}

/**
 * Consumer-owned persistence seam for the note domain.
 * Swap `MemoryNoteRepository` for `PrismaNoteRepository` without editing `NoteService` or `NoteController`.
 */
export interface NoteRepository {
  create(params: CreateNoteRecordParams): Promise<void>;
  getById(params: GetNoteByIdParams): Promise<Note>;
  list(params: ListNotesParams): Promise<Note[]>;
  update(params: UpdateNoteRecordParams): Promise<Note>;
  delete(params: DeleteNoteRecordParams): Promise<void>;
}

export const NOTE_REPOSITORY_TOKEN = Symbol('NOTE_REPOSITORY');

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new RequestAbortedError();
  }
}

/**
 * In-memory adapter for `NoteRepository` enabling fast unit & HTTP tests with zero database dependency.
 */
export class MemoryNoteRepository implements NoteRepository {
  private readonly items = new Map<NoteId, Note>();

  async create(params: CreateNoteRecordParams): Promise<void> {
    throwIfAborted(params.signal);
    this.items.set(params.note.id, { ...params.note });
  }

  async getById(params: GetNoteByIdParams): Promise<Note> {
    throwIfAborted(params.signal);
    const found = this.items.get(params.id);
    if (!found || found.ownerId !== params.ownerId) {
      throw new NoteNotFoundError();
    }
    return { ...found };
  }

  async list(params: ListNotesParams): Promise<Note[]> {
    throwIfAborted(params.signal);
    const { query } = params;
    const filtered: Note[] = [];
    for (const note of this.items.values()) {
      if (note.ownerId !== query.ownerId) {
        continue;
      }
      if (query.after) {
        const noteMs = note.createdAt.getTime();
        const cursorMs = query.after.createdAt.getTime();
        if (noteMs < cursorMs) {
          continue;
        }
        if (noteMs === cursorMs && note.id <= query.after.id) {
          continue;
        }
      }
      filtered.push({ ...note });
    }

    filtered.sort((a, b) => {
      const diff = a.createdAt.getTime() - b.createdAt.getTime();
      if (diff !== 0) {
        return diff;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    if (query.fetchLimit > 0 && filtered.length > query.fetchLimit) {
      return filtered.slice(0, query.fetchLimit);
    }
    return filtered;
  }

  async update(params: UpdateNoteRecordParams): Promise<Note> {
    throwIfAborted(params.signal);
    const { input, updatedAt } = params;
    const existing = this.items.get(input.id);
    if (!existing || existing.ownerId !== input.ownerId) {
      throw new NoteNotFoundError();
    }

    switch (input.precondition.kind) {
      case 'any':
        break;
      case 'versions':
        if (!input.precondition.versions.includes(existing.version)) {
          throw new NoteConflictError();
        }
        break;
      default: {
        const _exhaustive: never = input.precondition;
        throw new Error(`unhandled precondition: ${String(_exhaustive)}`);
      }
    }

    const updated: Note = {
      ...existing,
      title: input.title !== undefined ? input.title : existing.title,
      body: input.body !== undefined ? input.body : existing.body,
      version: existing.version + 1,
      updatedAt,
    };

    this.items.set(input.id, updated);
    return { ...updated };
  }

  async delete(params: DeleteNoteRecordParams): Promise<void> {
    throwIfAborted(params.signal);
    const existing = this.items.get(params.id);
    if (!existing || existing.ownerId !== params.ownerId) {
      throw new NoteNotFoundError();
    }
    this.items.delete(params.id);
  }
}
