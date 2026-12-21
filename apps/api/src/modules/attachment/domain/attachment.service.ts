import { randomUUID } from 'node:crypto';

import { type AppLogger, createSilentLogger } from '../../../platform/logger/logger';
import type { NoteEventPublisher } from '../../note/domain/note-event.bus';
import {
  type NoteId,
  type OperationCancellation,
  type OwnerId,
  RequestAbortedError,
} from '../../note/domain/note.model';
import type { NoteRepository } from '../../note/domain/note.repository';

import {
  type Attachment,
  type AttachmentId,
  AttachmentAbortedError,
  AttachmentLimitExceededError,
  AttachmentNotFoundError,
  AttachmentObjectInvalidError,
  AttachmentObjectMissingError,
  buildAttachmentStorageKey,
  DEFAULT_PENDING_CLEANUP_BATCH_SIZE,
  DOWNLOAD_URL_TTL_SECONDS,
  InvalidAttachmentContentTypeError,
  InvalidAttachmentFilenameError,
  InvalidAttachmentSizeError,
  isAllowedAttachmentContentType,
  isValidAttachmentFilename,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_ATTACHMENTS_PER_NOTE,
  MIN_ATTACHMENT_SIZE_BYTES,
  normalizeContentType,
  parseAttachmentId,
  PENDING_ATTACHMENT_TTL_MS,
  UPLOAD_URL_TTL_SECONDS,
} from './attachment.model';
import type { AttachmentRepository } from './attachment.repository';
import { AttachmentObjectCleanup } from './object-cleanup-queue';
import type { ObjectStoragePort, PresignedDownload, PresignedUpload } from './object-storage.port';

export interface PresignAttachmentCommand extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export interface PresignAttachmentResult {
  readonly attachment: Attachment;
  readonly upload: PresignedUpload;
}

export interface ConfirmAttachmentCommand extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
  readonly attachmentId: AttachmentId;
}

export interface ListAttachmentsCommand extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
}

export interface GetDownloadUrlCommand extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
  readonly attachmentId: AttachmentId;
}

export interface GetDownloadUrlResult extends PresignedDownload {
  readonly expiresInSeconds: number;
}

export interface RemoveAttachmentCommand extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
  readonly attachmentId: AttachmentId;
}

export interface CleanupAfterNoteDeletedCommand {
  readonly ownerId: OwnerId;
  readonly noteId: NoteId;
  readonly storageKeys: readonly string[];
}

export interface CleanupExpiredPendingOptions extends OperationCancellation {
  readonly olderThan?: Date | undefined;
  readonly batchSize?: number | undefined;
}

export interface CleanupExpiredPendingResult {
  readonly removedCount: number;
  readonly failedCount: number;
}

export interface NoteAttachmentCleanupAdapter {
  listStorageKeysForNote(cmd: ListAttachmentsCommand): Promise<readonly string[]>;
  onNoteDeleted(cmd: CleanupAfterNoteDeletedCommand): Promise<void>;
}

/**
 * Shared Note-deletion Attachment cleanup adapter so `NoteService.delete` and `AttachmentService`
 * reuse one implementation without coupling the Note slice to Attachment internals.
 */
export function createNoteAttachmentCleanup(deps: {
  readonly attachmentRepo: AttachmentRepository;
  readonly objectCleanup: AttachmentObjectCleanup;
  readonly log?: AppLogger | undefined;
}): NoteAttachmentCleanupAdapter {
  const log = deps.log ?? createSilentLogger();
  return {
    async listStorageKeysForNote(cmd: ListAttachmentsCommand): Promise<readonly string[]> {
      const items = await deps.attachmentRepo.listAllByNote({
        ownerId: cmd.ownerId,
        noteId: cmd.noteId,
        signal: cmd.signal,
        timeoutMs: cmd.timeoutMs,
      });
      return items.map((item) => item.storageKey);
    },

    async onNoteDeleted(cmd: CleanupAfterNoteDeletedCommand): Promise<void> {
      const keys = new Set(cmd.storageKeys);
      try {
        const residual = await deps.attachmentRepo.deleteAllByNote({
          ownerId: cmd.ownerId,
          noteId: cmd.noteId,
        });
        for (const item of residual) {
          keys.add(item.storageKey);
        }
      } catch (err) {
        log.warn(
          { err, note_id: cmd.noteId, owner_id: cmd.ownerId },
          'residual attachment cleanup after note delete failed',
        );
      }

      if (keys.size > 0) {
        deps.objectCleanup.enqueue([...keys]);
        log.info(
          { note_id: cmd.noteId, owner_id: cmd.ownerId, object_count: keys.size },
          'scheduled background attachment cleanup for deleted note',
        );
      }
    },
  };
}

/**
 * Pure domain service for Note Attachments (ADR 0008, ADR 0010).
 * Enforces ownership, size/type/count limits at both presign and confirm,
 * verifies stored objects before marking ready, removes objects asynchronously
 * on Attachment/Note deletion, reaps Pending Attachments older than 24 hours,
 * and never alters Note Version.
 */
export class AttachmentService {
  private readonly attachmentRepo: AttachmentRepository;
  private readonly noteRepo: NoteRepository;
  private readonly storage: ObjectStoragePort;
  private readonly events: NoteEventPublisher | undefined;
  private readonly objectCleanup: AttachmentObjectCleanup;
  private readonly pendingTtlMs: number;
  private readonly log: AppLogger;
  private readonly now: () => Date;

  constructor(deps: {
    readonly attachmentRepo: AttachmentRepository;
    readonly noteRepo: NoteRepository;
    readonly storage: ObjectStoragePort;
    readonly events?: NoteEventPublisher | undefined;
    readonly objectCleanup?: AttachmentObjectCleanup | undefined;
    readonly pendingTtlMs?: number | undefined;
    readonly log?: AppLogger | undefined;
    readonly now?: (() => Date) | undefined;
  }) {
    this.attachmentRepo = deps.attachmentRepo;
    this.noteRepo = deps.noteRepo;
    this.storage = deps.storage;
    this.events = deps.events;
    this.log = deps.log ?? createSilentLogger();
    this.objectCleanup =
      deps.objectCleanup ??
      new AttachmentObjectCleanup({
        storage: deps.storage,
        log: this.log,
      });
    this.pendingTtlMs = deps.pendingTtlMs ?? PENDING_ATTACHMENT_TTL_MS;
    this.now = deps.now ?? (() => new Date());
  }

  async presign(cmd: PresignAttachmentCommand): Promise<PresignAttachmentResult> {
    const filename = cmd.filename.trim();
    if (!isValidAttachmentFilename(filename)) {
      throw new InvalidAttachmentFilenameError();
    }

    const normalizedType = normalizeContentType(cmd.contentType);
    if (!isAllowedAttachmentContentType(normalizedType)) {
      throw new InvalidAttachmentContentTypeError();
    }

    if (
      !Number.isInteger(cmd.sizeBytes) ||
      cmd.sizeBytes < MIN_ATTACHMENT_SIZE_BYTES ||
      cmd.sizeBytes > MAX_ATTACHMENT_SIZE_BYTES
    ) {
      throw new InvalidAttachmentSizeError();
    }

    await this.assertNoteOwned(cmd);

    const readyCount = await this.attachmentRepo.countReady({
      ownerId: cmd.ownerId,
      noteId: cmd.noteId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    if (readyCount >= MAX_ATTACHMENTS_PER_NOTE) {
      throw new AttachmentLimitExceededError();
    }

    const id = parseAttachmentId(randomUUID());
    const storageKey = buildAttachmentStorageKey(cmd.noteId, id);
    const now = this.now();

    const upload = await this.storage.presignUpload({
      key: storageKey,
      contentType: normalizedType,
      sizeBytes: cmd.sizeBytes,
      expiresInSeconds: UPLOAD_URL_TTL_SECONDS,
      signal: cmd.signal,
    });

    const attachment = await this.attachmentRepo.createPending({
      attachment: {
        id,
        noteId: cmd.noteId,
        ownerId: cmd.ownerId,
        storageKey,
        filename,
        contentType: normalizedType,
        sizeBytes: cmd.sizeBytes,
        status: 'pending',
        createdAt: now,
        confirmedAt: null,
        updatedAt: now,
      },
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    this.log.info(
      {
        attachment_id: attachment.id,
        note_id: attachment.noteId,
        owner_id: attachment.ownerId,
        content_type: attachment.contentType,
        size_bytes: attachment.sizeBytes,
      },
      'attachment upload presigned',
    );

    return { attachment, upload };
  }

  async confirm(cmd: ConfirmAttachmentCommand): Promise<Attachment> {
    await this.assertNoteOwned(cmd);

    const attachment = await this.attachmentRepo.getById({
      ownerId: cmd.ownerId,
      noteId: cmd.noteId,
      attachmentId: cmd.attachmentId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    if (attachment.status === 'ready') {
      return attachment;
    }

    // Re-check declared limits at confirm (defense in depth).
    if (!isAllowedAttachmentContentType(attachment.contentType)) {
      throw new InvalidAttachmentContentTypeError();
    }
    if (
      !Number.isInteger(attachment.sizeBytes) ||
      attachment.sizeBytes < MIN_ATTACHMENT_SIZE_BYTES ||
      attachment.sizeBytes > MAX_ATTACHMENT_SIZE_BYTES
    ) {
      throw new InvalidAttachmentSizeError();
    }

    const readyCount = await this.attachmentRepo.countReady({
      ownerId: cmd.ownerId,
      noteId: cmd.noteId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
    if (readyCount >= MAX_ATTACHMENTS_PER_NOTE) {
      throw new AttachmentLimitExceededError();
    }

    const stored = await this.storage.headObject({
      key: attachment.storageKey,
      signal: cmd.signal,
    });
    if (!stored) {
      throw new AttachmentObjectMissingError();
    }

    if (
      !Number.isInteger(stored.sizeBytes) ||
      stored.sizeBytes < MIN_ATTACHMENT_SIZE_BYTES ||
      stored.sizeBytes > MAX_ATTACHMENT_SIZE_BYTES ||
      stored.sizeBytes !== attachment.sizeBytes
    ) {
      throw new AttachmentObjectInvalidError(
        `stored object size (${stored.sizeBytes} bytes) does not match declared size or exceeds the ${MAX_ATTACHMENT_SIZE_BYTES} byte limit`,
      );
    }

    const storedType =
      stored.contentType === undefined ? '' : normalizeContentType(stored.contentType);
    if (!isAllowedAttachmentContentType(storedType) || storedType !== attachment.contentType) {
      throw new AttachmentObjectInvalidError(
        `stored object content type "${storedType || 'unknown'}" does not match declared type "${attachment.contentType}"`,
      );
    }

    const confirmed = await this.attachmentRepo.markReady({
      ownerId: cmd.ownerId,
      noteId: cmd.noteId,
      attachmentId: cmd.attachmentId,
      maxPerNote: MAX_ATTACHMENTS_PER_NOTE,
      confirmedAt: this.now(),
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    this.events?.publish({
      type: 'attachment.added',
      ownerId: confirmed.ownerId,
      attachment: confirmed,
    });

    this.log.info(
      {
        attachment_id: confirmed.id,
        note_id: confirmed.noteId,
        owner_id: confirmed.ownerId,
        content_type: confirmed.contentType,
        size_bytes: confirmed.sizeBytes,
      },
      'attachment confirmed ready',
    );

    return confirmed;
  }

  async listReady(cmd: ListAttachmentsCommand): Promise<Attachment[]> {
    await this.assertNoteOwned(cmd);
    return this.attachmentRepo.listReady({
      ownerId: cmd.ownerId,
      noteId: cmd.noteId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });
  }

  async getDownloadUrl(cmd: GetDownloadUrlCommand): Promise<GetDownloadUrlResult> {
    await this.assertNoteOwned(cmd);

    const attachment = await this.attachmentRepo.getById({
      ownerId: cmd.ownerId,
      noteId: cmd.noteId,
      attachmentId: cmd.attachmentId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    if (attachment.status !== 'ready') {
      throw new AttachmentNotFoundError();
    }

    const signed = await this.storage.presignDownload({
      key: attachment.storageKey,
      filename: attachment.filename,
      contentType: attachment.contentType,
      expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
      signal: cmd.signal,
    });

    return {
      ...signed,
      expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
    };
  }

  /**
   * Removes an Attachment belonging to the Owner's Note without changing Note Version (ADR 0010),
   * and deletes the stored object asynchronously in the background.
   */
  async remove(cmd: RemoveAttachmentCommand): Promise<void> {
    await this.assertNoteOwned(cmd);

    const removed = await this.attachmentRepo.deleteById({
      ownerId: cmd.ownerId,
      noteId: cmd.noteId,
      attachmentId: cmd.attachmentId,
      signal: cmd.signal,
      timeoutMs: cmd.timeoutMs,
    });

    this.objectCleanup.enqueue([removed.storageKey]);

    if (removed.status === 'ready') {
      this.events?.publish({
        type: 'attachment.removed',
        ownerId: removed.ownerId,
        noteId: removed.noteId,
        attachmentId: removed.id,
      });
    }

    this.log.info(
      {
        attachment_id: removed.id,
        note_id: removed.noteId,
        owner_id: removed.ownerId,
      },
      'attachment removed',
    );
  }

  /**
   * Lists storage keys for all Attachments (pending and ready) of a Note prior to Note deletion.
   */
  async listStorageKeysForNote(cmd: ListAttachmentsCommand): Promise<readonly string[]> {
    return this.noteCleanupAdapter().listStorageKeysForNote(cmd);
  }

  /**
   * Removes any residual Attachment rows after a Note is deleted (Postgres ON DELETE CASCADE
   * already deletes rows; in-memory repositories delete them here) and schedules background
   * deletion of all stored objects.
   */
  async cleanupAfterNoteDeleted(cmd: CleanupAfterNoteDeletedCommand): Promise<void> {
    return this.noteCleanupAdapter().onNoteDeleted(cmd);
  }

  private noteCleanupAdapter(): NoteAttachmentCleanupAdapter {
    return createNoteAttachmentCleanup({
      attachmentRepo: this.attachmentRepo,
      objectCleanup: this.objectCleanup,
      log: this.log,
    });
  }

  /**
   * Removes Pending Attachments older than the TTL (24 hours by default) together with their
   * stored objects. Deletes each object before removing its `pending` row so transient storage
   * failures never leave orphaned objects behind and `ready` Attachments are never touched.
   */
  async cleanupExpiredPending(
    options: CleanupExpiredPendingOptions = {},
  ): Promise<CleanupExpiredPendingResult> {
    const olderThan = options.olderThan ?? new Date(this.now().getTime() - this.pendingTtlMs);
    const batchSize = Math.max(1, options.batchSize ?? DEFAULT_PENDING_CLEANUP_BATCH_SIZE);
    const attemptedFailedIds = new Set<AttachmentId>();

    let removedCount = 0;
    let failedCount = 0;

    while (true) {
      const expired = await this.attachmentRepo.listExpiredPending({
        olderThan,
        limit: batchSize,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
      });

      const candidates = expired.filter((item) => !attemptedFailedIds.has(item.id));
      if (candidates.length === 0) {
        break;
      }

      let removedInBatch = 0;
      for (const item of candidates) {
        try {
          await this.storage.deleteObject({
            key: item.storageKey,
            signal: options.signal,
          });
        } catch (err) {
          attemptedFailedIds.add(item.id);
          failedCount += 1;
          this.log.warn(
            { err, attachment_id: item.id, storage_key: item.storageKey },
            'failed to delete expired pending attachment object; keeping row for retry',
          );
          continue;
        }

        const deleted = await this.attachmentRepo.deletePendingById({
          id: item.id,
          signal: options.signal,
          timeoutMs: options.timeoutMs,
        });
        if (deleted) {
          removedCount += 1;
          removedInBatch += 1;
        }
      }

      if (expired.length < batchSize || removedInBatch === 0) {
        break;
      }
    }

    if (removedCount > 0 || failedCount > 0) {
      this.log.info(
        {
          removed_count: removedCount,
          failed_count: failedCount,
          older_than: olderThan.toISOString(),
        },
        'expired pending attachment cleanup finished',
      );
    }

    return { removedCount, failedCount };
  }

  /**
   * Waits for all queued background object deletions to complete.
   */
  async drainBackgroundCleanup(): Promise<void> {
    await this.objectCleanup.drain();
  }

  private async assertNoteOwned(
    params: OperationCancellation & { readonly ownerId: OwnerId; readonly noteId: NoteId },
  ): Promise<void> {
    try {
      await this.noteRepo.getById({
        ownerId: params.ownerId,
        id: params.noteId,
        signal: params.signal,
        timeoutMs: params.timeoutMs,
      });
    } catch (err) {
      if (err instanceof RequestAbortedError) {
        throw new AttachmentAbortedError(err.message);
      }
      throw err;
    }
  }
}
