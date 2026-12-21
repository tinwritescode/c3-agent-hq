import { randomUUID } from 'node:crypto';

import type { AppLogger } from '../../../platform/logger/logger';
import {
  type Cursor,
  type CursorPage,
  clampLimit,
  createCursorPage,
  decodeCursor,
  encodeCursor,
} from '../../../platform/pagination/pagination';

import type { NoteEventPublisher } from './note-event.bus';
import {
  type CreateNoteInput,
  countCodePoints,
  EmptyNoteUpdateError,
  InvalidNoteBodyError,
  InvalidNoteTitleError,
  InvalidNoteVersionError,
  MAX_NOTE_BODY_RUNES,
  MAX_NOTE_TITLE_RUNES,
  MAX_NOTE_VERSION,
  type Note,
  type NoteId,
  type OperationCancellation,
  type OwnerId,
  parseNoteId,
  parseOwnerId,
  type UpdateNoteInput,
} from './note.model';
import type { NoteRepository } from './note.repository';

export interface NoteAttachmentCleanupPort {
  /** Collects Attachment storage keys for a Note before it is deleted. */
  listStorageKeysForNote(
    params: OperationCancellation & {
      readonly ownerId: OwnerId;
      readonly noteId: NoteId;
    },
  ): Promise<readonly string[]>;
  /** Cleans up any residual Attachment rows and schedules background object deletion. */
  onNoteDeleted(params: {
    readonly ownerId: OwnerId;
    readonly noteId: NoteId;
    readonly storageKeys: readonly string[];
  }): Promise<void>;
}

export interface NoteServiceOptions {
  readonly repo: NoteRepository;
  readonly attachmentCleanup?: NoteAttachmentCleanupPort | undefined;
  readonly events?: NoteEventPublisher | undefined;
  readonly log?: AppLogger | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CreateNoteCommand extends CreateNoteInput, OperationCancellation {}

export interface GetNoteQuery extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly id: NoteId;
}

export interface ListNotesCommand extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly limit: number;
  readonly rawCursor?: string | undefined;
}

export interface UpdateNoteCommand extends UpdateNoteInput, OperationCancellation {}

export interface DeleteNoteCommand extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly id: NoteId;
}

/**
 * Owns note business rules and orchestrates persistence.
 * Strict Layer Separation (SoC): ZERO NestJS, Express, HTTP, JWT, or Prisma imports.
 */
export class NoteService {
  private readonly repo: NoteRepository;
  private readonly attachmentCleanup: NoteAttachmentCleanupPort | undefined;
  private readonly events: NoteEventPublisher | undefined;
  private readonly log: AppLogger | undefined;
  private readonly now: () => Date;

  constructor(options: NoteServiceOptions) {
    this.repo = options.repo;
    this.attachmentCleanup = options.attachmentCleanup;
    this.events = options.events;
    this.log = options.log;
    this.now = options.now ?? (() => new Date());
  }

  async create(input: CreateNoteCommand): Promise<Note> {
    const ownerId = parseOwnerId(input.ownerId);
    const title = validateTitle(input.title);
    const body = validateBody(input.body ?? '');
    const now = this.now();

    const note: Note = {
      id: parseNoteId(randomUUID()),
      ownerId,
      title,
      body,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };

    await this.repo.create({
      note,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    this.events?.publish({ type: 'note.created', ownerId, note });
    this.log?.info({ note_id: note.id, owner_id: note.ownerId }, 'note created');
    return note;
  }

  async get(query: GetNoteQuery): Promise<Note> {
    const ownerId = parseOwnerId(query.ownerId);
    return this.repo.getById({
      ownerId,
      id: query.id,
      signal: query.signal,
      timeoutMs: query.timeoutMs,
    });
  }

  /**
   * Returns an owner-scoped, cursor-paginated page of notes using the N+1 keyset strategy
   * (no COUNT(*), O(1) index seek, zero drift when new notes arrive).
   */
  async list(options: ListNotesCommand): Promise<CursorPage<Note>> {
    const ownerId = parseOwnerId(options.ownerId);
    const clamped = clampLimit(options.limit);

    let after: Cursor | undefined;
    if (options.rawCursor && options.rawCursor !== '') {
      after = decodeCursor(options.rawCursor);
    }

    const rows = await this.repo.list({
      query: {
        ownerId,
        fetchLimit: clamped + 1,
        after,
      },
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });

    return createCursorPage(rows, clamped, (note) =>
      encodeCursor(note.createdAtIso ?? note.createdAt, note.id),
    );
  }

  async update(input: UpdateNoteCommand): Promise<Note> {
    const ownerId = parseOwnerId(input.ownerId);

    if (input.title === undefined && input.body === undefined) {
      throw new EmptyNoteUpdateError();
    }

    const title = input.title !== undefined ? validateTitle(input.title) : undefined;
    const body = input.body !== undefined ? validateBody(input.body) : undefined;

    switch (input.precondition.kind) {
      case 'any':
        break;
      case 'versions':
        for (const version of input.precondition.versions) {
          if (!Number.isInteger(version) || version < 1 || version > MAX_NOTE_VERSION) {
            throw new InvalidNoteVersionError();
          }
        }
        break;
      default: {
        const _exhaustive: never = input.precondition;
        throw new Error(`unhandled precondition: ${String(_exhaustive)}`);
      }
    }

    const updated = await this.repo.update({
      input: {
        id: input.id,
        ownerId,
        title,
        body,
        precondition: input.precondition,
      },
      updatedAt: this.now(),
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });

    this.events?.publish({ type: 'note.updated', ownerId, note: updated });
    this.log?.info(
      {
        note_id: updated.id,
        owner_id: updated.ownerId,
        version: updated.version,
      },
      'note updated',
    );
    return updated;
  }

  async delete(command: DeleteNoteCommand): Promise<void> {
    const ownerId = parseOwnerId(command.ownerId);
    const storageKeys = this.attachmentCleanup
      ? await this.attachmentCleanup.listStorageKeysForNote({
          ownerId,
          noteId: command.id,
          signal: command.signal,
          timeoutMs: command.timeoutMs,
        })
      : [];
    await this.repo.delete({
      ownerId,
      id: command.id,
      signal: command.signal,
      timeoutMs: command.timeoutMs,
    });
    if (this.attachmentCleanup) {
      await this.attachmentCleanup.onNoteDeleted({
        ownerId,
        noteId: command.id,
        storageKeys,
      });
    }
    this.events?.publish({ type: 'note.deleted', ownerId, noteId: command.id });
    this.log?.info({ note_id: command.id, owner_id: ownerId }, 'note deleted');
  }
}

/**
 * Intentional defense-in-depth domain invariant: HTTP DTOs enforce `MAX_NOTE_TITLE_RUNES`
 * at the OpenAPI boundary, while `NoteService` enforces the same shared rule for
 * non-HTTP callers (CLIs, background jobs, direct unit tests) using the single source
 * of truth `MAX_NOTE_TITLE_RUNES` and `countCodePoints` from `note.model.ts`.
 */
function validateTitle(raw: string): string {
  const title = raw.trim();
  const runeCount = countCodePoints(title);
  if (runeCount === 0 || runeCount > MAX_NOTE_TITLE_RUNES) {
    throw new InvalidNoteTitleError();
  }
  return title;
}

/**
 * Intentional defense-in-depth domain invariant mirroring `MAX_NOTE_BODY_RUNES`
 * from `note.model.ts` so non-HTTP callers cannot bypass the body length bound.
 */
function validateBody(raw: string): string {
  const body = raw.trim();
  if (countCodePoints(body) > MAX_NOTE_BODY_RUNES) {
    throw new InvalidNoteBodyError();
  }
  return body;
}
