import {
  type Attachment,
  type AttachmentId,
  type AttachmentJson,
  toAttachmentJson,
} from '../../attachment/domain/attachment.model';

import {
  type NoteImportJob,
  type NoteImportJobJson,
  toNoteImportJobJson,
} from './note-import.model';
import { type Note, type NoteId, type NoteJson, type OwnerId, toNoteJson } from './note.model';

export const NOTE_EVENT_TYPES = [
  'note.created',
  'note.updated',
  'note.deleted',
  'attachment.added',
  'attachment.removed',
  'import.finished',
] as const;

export type NoteEventType = (typeof NOTE_EVENT_TYPES)[number];

export interface NoteCreatedEvent {
  readonly type: 'note.created';
  readonly ownerId: OwnerId;
  readonly note: Note;
}

export interface NoteUpdatedEvent {
  readonly type: 'note.updated';
  readonly ownerId: OwnerId;
  readonly note: Note;
}

export interface NoteDeletedEvent {
  readonly type: 'note.deleted';
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
}

export interface AttachmentAddedEvent {
  readonly type: 'attachment.added';
  readonly ownerId: OwnerId;
  readonly attachment: Attachment;
}

export interface AttachmentRemovedEvent {
  readonly type: 'attachment.removed';
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
  readonly attachmentId: AttachmentId;
}

export interface ImportFinishedEvent {
  readonly type: 'import.finished';
  readonly ownerId: OwnerId;
  readonly job: NoteImportJob;
}

/**
 * Live Note Event emitted to the authenticated Owner's connected devices (ADR 0009).
 * Covers Note changes, ready Attachment changes, and terminal Note Import Jobs.
 */
export type NoteEvent =
  | NoteCreatedEvent
  | NoteUpdatedEvent
  | NoteDeletedEvent
  | AttachmentAddedEvent
  | AttachmentRemovedEvent
  | ImportFinishedEvent;

export type NoteEventJson =
  | {
      readonly type: 'note.created';
      readonly note: NoteJson;
    }
  | {
      readonly type: 'note.updated';
      readonly note: NoteJson;
    }
  | {
      readonly type: 'note.deleted';
      readonly note_id: string;
    }
  | {
      readonly type: 'attachment.added';
      readonly attachment: AttachmentJson;
    }
  | {
      readonly type: 'attachment.removed';
      readonly note_id: string;
      readonly attachment_id: string;
    }
  | {
      readonly type: 'import.finished';
      readonly job: NoteImportJobJson;
    };

export function toNoteEventJson(event: NoteEvent): NoteEventJson {
  switch (event.type) {
    case 'note.created':
      return {
        type: 'note.created',
        note: toNoteJson(event.note),
      };
    case 'note.updated':
      return {
        type: 'note.updated',
        note: toNoteJson(event.note),
      };
    case 'note.deleted':
      return {
        type: 'note.deleted',
        note_id: event.noteId,
      };
    case 'attachment.added':
      return {
        type: 'attachment.added',
        attachment: toAttachmentJson(event.attachment),
      };
    case 'attachment.removed':
      return {
        type: 'attachment.removed',
        note_id: event.noteId,
        attachment_id: event.attachmentId,
      };
    case 'import.finished':
      return {
        type: 'import.finished',
        job: toNoteImportJobJson(event.job),
      };
    default: {
      const _exhaustive: never = event;
      throw new Error(`unhandled note event: ${String(_exhaustive)}`);
    }
  }
}
