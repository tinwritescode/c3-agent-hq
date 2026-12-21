import type { NoteId, OperationCancellation, OwnerId } from '../../note/domain/note.model';

import {
  type Attachment,
  type AttachmentId,
  AttachmentLimitExceededError,
  AttachmentNotFoundError,
} from './attachment.model';

export const ATTACHMENT_REPOSITORY_TOKEN = Symbol('ATTACHMENT_REPOSITORY');

export interface CreatePendingAttachmentParams extends OperationCancellation {
  readonly attachment: Attachment;
}

export interface GetAttachmentByIdParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
  readonly attachmentId: AttachmentId;
}

export interface ListReadyAttachmentsParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
}

export interface CountReadyAttachmentsParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
}

export interface MarkAttachmentReadyParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
  readonly attachmentId: AttachmentId;
  readonly maxPerNote: number;
  readonly confirmedAt: Date;
}

export interface DeleteAttachmentByIdParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
  readonly attachmentId: AttachmentId;
}

export interface ListAllAttachmentsByNoteParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
}

export interface DeleteAllAttachmentsByNoteParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
}

export interface ListExpiredPendingAttachmentsParams extends OperationCancellation {
  readonly olderThan: Date;
  readonly limit: number;
}

export interface DeletePendingAttachmentByIdParams extends OperationCancellation {
  readonly id: AttachmentId;
}

export interface AttachmentRepository {
  createPending(params: CreatePendingAttachmentParams): Promise<Attachment>;
  getById(params: GetAttachmentByIdParams): Promise<Attachment>;
  listReady(params: ListReadyAttachmentsParams): Promise<Attachment[]>;
  listAllByNote(params: ListAllAttachmentsByNoteParams): Promise<Attachment[]>;
  countReady(params: CountReadyAttachmentsParams): Promise<number>;
  markReady(params: MarkAttachmentReadyParams): Promise<Attachment>;
  deleteById(params: DeleteAttachmentByIdParams): Promise<Attachment>;
  deleteAllByNote(params: DeleteAllAttachmentsByNoteParams): Promise<Attachment[]>;
  listExpiredPending(params: ListExpiredPendingAttachmentsParams): Promise<Attachment[]>;
  deletePendingById(params: DeletePendingAttachmentByIdParams): Promise<boolean>;
}

/**
 * In-memory AttachmentRepository for fast unit and HTTP tests.
 */
export class MemoryAttachmentRepository implements AttachmentRepository {
  private readonly attachments = new Map<AttachmentId, Attachment>();

  async createPending(params: CreatePendingAttachmentParams): Promise<Attachment> {
    const stored: Attachment = { ...params.attachment };
    this.attachments.set(stored.id, stored);
    return { ...stored };
  }

  async getById(params: GetAttachmentByIdParams): Promise<Attachment> {
    const found = this.attachments.get(params.attachmentId);
    if (!found || found.ownerId !== params.ownerId || found.noteId !== params.noteId) {
      throw new AttachmentNotFoundError();
    }
    return { ...found };
  }

  async listReady(params: ListReadyAttachmentsParams): Promise<Attachment[]> {
    const items: Attachment[] = [];
    for (const attachment of this.attachments.values()) {
      if (
        attachment.ownerId === params.ownerId &&
        attachment.noteId === params.noteId &&
        attachment.status === 'ready'
      ) {
        items.push({ ...attachment });
      }
    }
    items.sort((a, b) => {
      const diff = a.createdAt.getTime() - b.createdAt.getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    return items;
  }

  async countReady(params: CountReadyAttachmentsParams): Promise<number> {
    let count = 0;
    for (const attachment of this.attachments.values()) {
      if (
        attachment.ownerId === params.ownerId &&
        attachment.noteId === params.noteId &&
        attachment.status === 'ready'
      ) {
        count += 1;
      }
    }
    return count;
  }

  async markReady(params: MarkAttachmentReadyParams): Promise<Attachment> {
    const found = this.attachments.get(params.attachmentId);
    if (!found || found.ownerId !== params.ownerId || found.noteId !== params.noteId) {
      throw new AttachmentNotFoundError();
    }
    if (found.status === 'ready') {
      return { ...found };
    }
    const readyCount = await this.countReady({
      ownerId: params.ownerId,
      noteId: params.noteId,
    });
    if (readyCount >= params.maxPerNote) {
      throw new AttachmentLimitExceededError();
    }
    const updated: Attachment = {
      ...found,
      status: 'ready',
      confirmedAt: params.confirmedAt,
      updatedAt: params.confirmedAt,
    };
    this.attachments.set(updated.id, updated);
    return { ...updated };
  }

  async listAllByNote(params: ListAllAttachmentsByNoteParams): Promise<Attachment[]> {
    const items: Attachment[] = [];
    for (const attachment of this.attachments.values()) {
      if (attachment.ownerId === params.ownerId && attachment.noteId === params.noteId) {
        items.push({ ...attachment });
      }
    }
    items.sort((a, b) => {
      const diff = a.createdAt.getTime() - b.createdAt.getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    return items;
  }

  async deleteById(params: DeleteAttachmentByIdParams): Promise<Attachment> {
    const found = this.attachments.get(params.attachmentId);
    if (!found || found.ownerId !== params.ownerId || found.noteId !== params.noteId) {
      throw new AttachmentNotFoundError();
    }
    this.attachments.delete(params.attachmentId);
    return { ...found };
  }

  async deleteAllByNote(params: DeleteAllAttachmentsByNoteParams): Promise<Attachment[]> {
    const removed = await this.listAllByNote(params);
    for (const item of removed) {
      this.attachments.delete(item.id);
    }
    return removed;
  }

  async listExpiredPending(params: ListExpiredPendingAttachmentsParams): Promise<Attachment[]> {
    const cutoffMs = params.olderThan.getTime();
    const expired: Attachment[] = [];
    for (const attachment of this.attachments.values()) {
      if (attachment.status === 'pending' && attachment.createdAt.getTime() < cutoffMs) {
        expired.push({ ...attachment });
      }
    }
    expired.sort((a, b) => {
      const diff = a.createdAt.getTime() - b.createdAt.getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    return expired.slice(0, Math.max(0, params.limit));
  }

  async deletePendingById(params: DeletePendingAttachmentByIdParams): Promise<boolean> {
    const found = this.attachments.get(params.id);
    if (!found || found.status !== 'pending') {
      return false;
    }
    this.attachments.delete(params.id);
    return true;
  }
}
