import { describe, expect, test } from 'bun:test';

import type { NoteEvent } from '../../note/domain/note-event';
import { InMemoryNoteEventBus } from '../../note/domain/note-event.bus';
import { NoteNotFoundError, parseOwnerId } from '../../note/domain/note.model';
import { MemoryNoteRepository } from '../../note/domain/note.repository';
import { NoteService } from '../../note/domain/note.service';

import {
  ALLOWED_ATTACHMENT_CONTENT_TYPES,
  AttachmentLimitExceededError,
  AttachmentNotFoundError,
  AttachmentObjectInvalidError,
  AttachmentObjectMissingError,
  AttachmentStorageUnavailableError,
  DOWNLOAD_URL_TTL_SECONDS,
  InvalidAttachmentContentTypeError,
  InvalidAttachmentFilenameError,
  InvalidAttachmentSizeError,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_ATTACHMENTS_PER_NOTE,
  PENDING_ATTACHMENT_TTL_MS,
} from './attachment.model';
import { MemoryAttachmentRepository } from './attachment.repository';
import { AttachmentService, createNoteAttachmentCleanup } from './attachment.service';
import { AttachmentObjectCleanup } from './object-cleanup-queue';
import { MemoryObjectStorage } from './object-storage.port';

function createFixture(options?: { now?: () => Date; storage?: MemoryObjectStorage }) {
  const noteRepo = new MemoryNoteRepository();
  const events = new InMemoryNoteEventBus();
  const attachmentRepo = new MemoryAttachmentRepository();
  const storage = options?.storage ?? new MemoryObjectStorage();
  const objectCleanup = new AttachmentObjectCleanup({
    storage,
    maxAttempts: 3,
    retryBaseDelayMs: 1,
  });
  const noteService = new NoteService({
    repo: noteRepo,
    attachmentCleanup: createNoteAttachmentCleanup({ attachmentRepo, objectCleanup }),
    events,
    now: options?.now,
  });
  const service = new AttachmentService({
    attachmentRepo,
    noteRepo,
    storage,
    events,
    objectCleanup,
    now: options?.now,
  });
  return { noteRepo, noteService, attachmentRepo, storage, events, objectCleanup, service };
}

describe('AttachmentService domain rules', () => {
  const alice = parseOwnerId('alice');
  const bob = parseOwnerId('bob');

  test('presigns, verifies stored object, confirms ready, and issues 5-minute download URL', async () => {
    const { noteService, storage, service } = createFixture();
    const note = await noteService.create({ ownerId: alice, title: 'Design doc', body: 'v1' });

    const { attachment, upload } = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'diagram.png',
      contentType: 'image/png',
      sizeBytes: 4,
    });

    expect(attachment.status).toBe('pending');
    expect(attachment.confirmedAt).toBeNull();
    expect(upload.method).toBe('PUT');
    expect(upload.headers['Content-Type']).toBe('image/png');

    // Pending Attachment is not listed and cannot be viewed yet.
    expect(await service.listReady({ ownerId: alice, noteId: note.id })).toEqual([]);
    await expect(
      service.getDownloadUrl({ ownerId: alice, noteId: note.id, attachmentId: attachment.id }),
    ).rejects.toBeInstanceOf(AttachmentNotFoundError);

    // Simulate direct upload to storage.
    storage.putObject(attachment.storageKey, {
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      contentType: 'image/png',
    });

    const ready = await service.confirm({
      ownerId: alice,
      noteId: note.id,
      attachmentId: attachment.id,
    });
    expect(ready.status).toBe('ready');
    expect(ready.confirmedAt).not.toBeNull();

    // Confirming again is idempotent.
    const confirmedAgain = await service.confirm({
      ownerId: alice,
      noteId: note.id,
      attachmentId: attachment.id,
    });
    expect(confirmedAgain.id).toBe(ready.id);
    expect(confirmedAgain.status).toBe('ready');

    // Ready Attachment is listed and produces a 5-minute download URL.
    const listed = await service.listReady({ ownerId: alice, noteId: note.id });
    expect(listed.map((item) => item.id)).toEqual([ready.id]);

    const download = await service.getDownloadUrl({
      ownerId: alice,
      noteId: note.id,
      attachmentId: ready.id,
    });
    expect(download.expiresInSeconds).toBe(DOWNLOAD_URL_TTL_SECONDS);
    expect(download.url).toContain(attachment.storageKey);

    // Note Version is untouched (ADR 0010).
    const afterNote = await noteService.get({ ownerId: alice, id: note.id });
    expect(afterNote.version).toBe(1);
  });

  test('allows every supported MIME type and rejects unsupported types, invalid filenames, and bad sizes', async () => {
    const { noteService, service } = createFixture();
    const note = await noteService.create({ ownerId: alice, title: 'Types' });

    for (const contentType of ALLOWED_ATTACHMENT_CONTENT_TYPES) {
      const { attachment } = await service.presign({
        ownerId: alice,
        noteId: note.id,
        filename: 'sample.bin',
        contentType,
        sizeBytes: 16,
      });
      expect(attachment.contentType).toBe(contentType);
    }

    await expect(
      service.presign({
        ownerId: alice,
        noteId: note.id,
        filename: 'script.js',
        contentType: 'application/javascript',
        sizeBytes: 10,
      }),
    ).rejects.toBeInstanceOf(InvalidAttachmentContentTypeError);

    await expect(
      service.presign({
        ownerId: alice,
        noteId: note.id,
        filename: '../secret.txt',
        contentType: 'text/plain',
        sizeBytes: 10,
      }),
    ).rejects.toBeInstanceOf(InvalidAttachmentFilenameError);

    await expect(
      service.presign({
        ownerId: alice,
        noteId: note.id,
        filename: 'empty.txt',
        contentType: 'text/plain',
        sizeBytes: 0,
      }),
    ).rejects.toBeInstanceOf(InvalidAttachmentSizeError);

    await expect(
      service.presign({
        ownerId: alice,
        noteId: note.id,
        filename: 'huge.pdf',
        contentType: 'application/pdf',
        sizeBytes: MAX_ATTACHMENT_SIZE_BYTES + 1,
      }),
    ).rejects.toBeInstanceOf(InvalidAttachmentSizeError);
  });

  test('checks stored object existence, size, content type, and 10-per-Note limit at confirm', async () => {
    const { noteService, storage, service } = createFixture();
    const note = await noteService.create({ ownerId: alice, title: 'Limits' });

    const missing = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'missing.txt',
      contentType: 'text/plain',
      sizeBytes: 5,
    });
    await expect(
      service.confirm({ ownerId: alice, noteId: note.id, attachmentId: missing.attachment.id }),
    ).rejects.toBeInstanceOf(AttachmentObjectMissingError);

    // Mismatched size stored in object storage.
    storage.putObject(missing.attachment.storageKey, {
      body: new Uint8Array([1, 2, 3]),
      contentType: 'text/plain',
    });
    await expect(
      service.confirm({ ownerId: alice, noteId: note.id, attachmentId: missing.attachment.id }),
    ).rejects.toBeInstanceOf(AttachmentObjectInvalidError);

    // Mismatched content type stored in object storage.
    storage.putObject(missing.attachment.storageKey, {
      body: new Uint8Array([1, 2, 3, 4, 5]),
      contentType: 'text/html',
    });
    await expect(
      service.confirm({ ownerId: alice, noteId: note.id, attachmentId: missing.attachment.id }),
    ).rejects.toBeInstanceOf(AttachmentObjectInvalidError);

    // Presign 11 uploads concurrently before confirming any, then confirm 10: the 11th must fail at confirm.
    const presigned = [];
    for (let i = 0; i < MAX_ATTACHMENTS_PER_NOTE + 1; i += 1) {
      const result = await service.presign({
        ownerId: alice,
        noteId: note.id,
        filename: `file-${i}.txt`,
        contentType: 'text/plain',
        sizeBytes: 3,
      });
      storage.putObject(result.attachment.storageKey, {
        body: new Uint8Array([97, 98, 99]),
        contentType: 'text/plain',
      });
      presigned.push(result.attachment);
    }

    for (let i = 0; i < MAX_ATTACHMENTS_PER_NOTE; i += 1) {
      const att = presigned[i];
      if (!att) throw new Error('expected attachment');
      await service.confirm({ ownerId: alice, noteId: note.id, attachmentId: att.id });
    }

    const eleventh = presigned[MAX_ATTACHMENTS_PER_NOTE];
    if (!eleventh) throw new Error('expected eleventh attachment');
    await expect(
      service.confirm({ ownerId: alice, noteId: note.id, attachmentId: eleventh.id }),
    ).rejects.toBeInstanceOf(AttachmentLimitExceededError);

    // New presign also fails once 10 are ready.
    await expect(
      service.presign({
        ownerId: alice,
        noteId: note.id,
        filename: 'file-12.txt',
        contentType: 'text/plain',
        sizeBytes: 3,
      }),
    ).rejects.toBeInstanceOf(AttachmentLimitExceededError);
  });

  test('enforces Owner isolation across all attachment operations', async () => {
    const { noteService, storage, service } = createFixture();
    const note = await noteService.create({ ownerId: alice, title: 'Private' });
    const { attachment } = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'secret.txt',
      contentType: 'text/plain',
      sizeBytes: 4,
    });
    storage.putObject(attachment.storageKey, {
      body: new TextEncoder().encode('data'),
      contentType: 'text/plain',
    });
    await service.confirm({ ownerId: alice, noteId: note.id, attachmentId: attachment.id });

    await expect(service.listReady({ ownerId: bob, noteId: note.id })).rejects.toBeInstanceOf(
      NoteNotFoundError,
    );
    await expect(
      service.presign({
        ownerId: bob,
        noteId: note.id,
        filename: 'x.txt',
        contentType: 'text/plain',
        sizeBytes: 1,
      }),
    ).rejects.toBeInstanceOf(NoteNotFoundError);
    await expect(
      service.confirm({ ownerId: bob, noteId: note.id, attachmentId: attachment.id }),
    ).rejects.toBeInstanceOf(NoteNotFoundError);
    await expect(
      service.getDownloadUrl({ ownerId: bob, noteId: note.id, attachmentId: attachment.id }),
    ).rejects.toBeInstanceOf(NoteNotFoundError);
    await expect(
      service.remove({ ownerId: bob, noteId: note.id, attachmentId: attachment.id }),
    ).rejects.toBeInstanceOf(NoteNotFoundError);
  });

  test('removes an Attachment, deletes its object in the background, and preserves Note Version', async () => {
    const { noteService, storage, service } = createFixture();
    const note = await noteService.create({ ownerId: alice, title: 'Removable' });
    const { attachment } = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'photo.png',
      contentType: 'image/png',
      sizeBytes: 4,
    });
    storage.putObject(attachment.storageKey, {
      body: new Uint8Array([1, 2, 3, 4]),
      contentType: 'image/png',
    });
    await service.confirm({ ownerId: alice, noteId: note.id, attachmentId: attachment.id });

    await service.remove({ ownerId: alice, noteId: note.id, attachmentId: attachment.id });

    // Row is removed immediately and Note Version is untouched (ADR 0010).
    expect(await service.listReady({ ownerId: alice, noteId: note.id })).toEqual([]);
    expect((await noteService.get({ ownerId: alice, id: note.id })).version).toBe(1);
    await expect(
      service.remove({ ownerId: alice, noteId: note.id, attachmentId: attachment.id }),
    ).rejects.toBeInstanceOf(AttachmentNotFoundError);

    // Background deletion removes the stored object.
    await service.drainBackgroundCleanup();
    expect(await storage.headObject({ key: attachment.storageKey })).toBeUndefined();
  });

  test('deleting a Note deletes its ready and pending Attachments and removes their objects in the background', async () => {
    const { noteService, attachmentRepo, storage, service } = createFixture();
    const note = await noteService.create({ ownerId: alice, title: 'Cascade Delete' });

    const readyPresign = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'ready.txt',
      contentType: 'text/plain',
      sizeBytes: 5,
    });
    storage.putObject(readyPresign.attachment.storageKey, {
      body: new TextEncoder().encode('ready'),
      contentType: 'text/plain',
    });
    await service.confirm({
      ownerId: alice,
      noteId: note.id,
      attachmentId: readyPresign.attachment.id,
    });

    const pendingPresign = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'pending.txt',
      contentType: 'text/plain',
      sizeBytes: 7,
    });
    storage.putObject(pendingPresign.attachment.storageKey, {
      body: new TextEncoder().encode('pending'),
      contentType: 'text/plain',
    });

    // Bob cannot delete Alice's Note and must not trigger any object deletion.
    await expect(noteService.delete({ ownerId: bob, id: note.id })).rejects.toBeInstanceOf(
      NoteNotFoundError,
    );
    await service.drainBackgroundCleanup();
    expect(await storage.headObject({ key: readyPresign.attachment.storageKey })).toBeDefined();
    expect(await storage.headObject({ key: pendingPresign.attachment.storageKey })).toBeDefined();

    // Alice deletes the Note -> rows gone and both objects deleted in the background.
    await noteService.delete({ ownerId: alice, id: note.id });
    expect(await attachmentRepo.listAllByNote({ ownerId: alice, noteId: note.id })).toEqual([]);

    await service.drainBackgroundCleanup();
    expect(await storage.headObject({ key: readyPresign.attachment.storageKey })).toBeUndefined();
    expect(await storage.headObject({ key: pendingPresign.attachment.storageKey })).toBeUndefined();
  });

  test('removes Pending Attachments older than 24 hours with their objects and preserves fresh or ready ones', async () => {
    let currentTime = new Date('2026-12-20T00:00:00Z');
    const { noteService, attachmentRepo, storage, service } = createFixture({
      now: () => currentTime,
    });

    const note = await noteService.create({ ownerId: alice, title: 'Pending Cleanup' });

    // T = 0h: Create an expired pending attachment with an uploaded object, one without an object,
    // and one attachment that gets confirmed ready.
    const oldPendingWithObj = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'stale-uploaded.txt',
      contentType: 'text/plain',
      sizeBytes: 5,
    });
    storage.putObject(oldPendingWithObj.attachment.storageKey, {
      body: new TextEncoder().encode('stale'),
      contentType: 'text/plain',
    });

    await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'stale-empty.txt',
      contentType: 'text/plain',
      sizeBytes: 5,
    });

    const oldReady = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'confirmed.txt',
      contentType: 'text/plain',
      sizeBytes: 2,
    });
    storage.putObject(oldReady.attachment.storageKey, {
      body: new TextEncoder().encode('ok'),
      contentType: 'text/plain',
    });
    await service.confirm({
      ownerId: alice,
      noteId: note.id,
      attachmentId: oldReady.attachment.id,
    });

    // T = 23h: Create a fresh pending attachment that must NOT be removed at T = 24h01m.
    currentTime = new Date(currentTime.getTime() + PENDING_ATTACHMENT_TTL_MS - 60 * 60 * 1000);
    const freshPending = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'fresh-pending.txt',
      contentType: 'text/plain',
      sizeBytes: 5,
    });
    storage.putObject(freshPending.attachment.storageKey, {
      body: new TextEncoder().encode('fresh'),
      contentType: 'text/plain',
    });

    // Advance to T = 24h01m so T=0h pending attachments are strictly older than 24 hours.
    currentTime = new Date('2026-12-21T00:01:00Z');
    const result = await service.cleanupExpiredPending();
    expect(result).toEqual({ removedCount: 2, failedCount: 0 });

    // Both stale pending rows and the stale object are gone.
    expect(
      await storage.headObject({ key: oldPendingWithObj.attachment.storageKey }),
    ).toBeUndefined();
    const remaining = await attachmentRepo.listAllByNote({ ownerId: alice, noteId: note.id });
    expect(remaining.map((item) => item.id).toSorted()).toEqual(
      [oldReady.attachment.id, freshPending.attachment.id].toSorted(),
    );

    // Ready and fresh pending objects remain untouched, and Note Version is still 1.
    expect(await storage.headObject({ key: oldReady.attachment.storageKey })).toBeDefined();
    expect(await storage.headObject({ key: freshPending.attachment.storageKey })).toBeDefined();
    expect((await noteService.get({ ownerId: alice, id: note.id })).version).toBe(1);
  });

  test('keeps an expired Pending Attachment row for retry when storage delete fails, and retries background deletes', async () => {
    let failNextDeletes = 1;
    class FlakyMemoryStorage extends MemoryObjectStorage {
      override async deleteObject(params: { readonly key: string }): Promise<void> {
        if (failNextDeletes > 0) {
          failNextDeletes -= 1;
          throw new AttachmentStorageUnavailableError('transient outage');
        }
        return super.deleteObject(params);
      }
    }

    let currentTime = new Date('2026-12-20T00:00:00Z');
    const storage = new FlakyMemoryStorage();
    const { noteService, attachmentRepo, service } = createFixture({
      now: () => currentTime,
      storage,
    });

    const note = await noteService.create({ ownerId: alice, title: 'Retry Check' });
    const pending = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'retry.txt',
      contentType: 'text/plain',
      sizeBytes: 5,
    });
    storage.putObject(pending.attachment.storageKey, {
      body: new TextEncoder().encode('retry'),
      contentType: 'text/plain',
    });

    // Advance past 24h: first sweep fails on storage -> row is kept so object is not orphaned.
    currentTime = new Date('2026-12-21T01:00:00Z');
    expect(await service.cleanupExpiredPending()).toEqual({ removedCount: 0, failedCount: 1 });
    expect(await attachmentRepo.listAllByNote({ ownerId: alice, noteId: note.id })).toHaveLength(1);
    expect(await storage.headObject({ key: pending.attachment.storageKey })).toBeDefined();

    // Next sweep succeeds -> both object and row are removed.
    expect(await service.cleanupExpiredPending()).toEqual({ removedCount: 1, failedCount: 0 });
    expect(await attachmentRepo.listAllByNote({ ownerId: alice, noteId: note.id })).toHaveLength(0);
    expect(await storage.headObject({ key: pending.attachment.storageKey })).toBeUndefined();

    // Background object cleanup retries transient failures automatically.
    const removable = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'bg-retry.txt',
      contentType: 'text/plain',
      sizeBytes: 2,
    });
    storage.putObject(removable.attachment.storageKey, {
      body: new TextEncoder().encode('bg'),
      contentType: 'text/plain',
    });
    await service.confirm({
      ownerId: alice,
      noteId: note.id,
      attachmentId: removable.attachment.id,
    });

    failNextDeletes = 2;
    await service.remove({
      ownerId: alice,
      noteId: note.id,
      attachmentId: removable.attachment.id,
    });
    await service.drainBackgroundCleanup();
    expect(await storage.headObject({ key: removable.attachment.storageKey })).toBeUndefined();
  });

  test('publishes attachment.added only once when confirmed ready and never on presign', async () => {
    const { noteService, storage, events, service } = createFixture();
    const note = await noteService.create({ ownerId: alice, title: 'Evented Note' });

    const aliceEvents: NoteEvent[] = [];
    const bobEvents: NoteEvent[] = [];
    events.subscribe(alice, { onEvent: (event) => aliceEvents.push(event) });
    events.subscribe(bob, { onEvent: (event) => bobEvents.push(event) });

    // Presign creates a Pending Attachment -> must NOT emit attachment.added.
    const { attachment } = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'diagram.png',
      contentType: 'image/png',
      sizeBytes: 4,
    });
    expect(aliceEvents).toEqual([]);

    // Confirm fails while object is missing -> must NOT emit attachment.added.
    await expect(
      service.confirm({ ownerId: alice, noteId: note.id, attachmentId: attachment.id }),
    ).rejects.toBeInstanceOf(AttachmentObjectMissingError);
    expect(aliceEvents).toEqual([]);

    // Upload object and confirm -> emits exactly one attachment.added event for Alice.
    storage.putObject(attachment.storageKey, {
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      contentType: 'image/png',
    });
    const ready = await service.confirm({
      ownerId: alice,
      noteId: note.id,
      attachmentId: attachment.id,
    });
    expect(aliceEvents).toHaveLength(1);
    expect(aliceEvents[0]).toEqual({
      type: 'attachment.added',
      ownerId: alice,
      attachment: ready,
    });
    expect(bobEvents).toEqual([]);

    // Idempotent second confirm must NOT emit a duplicate attachment.added event.
    await service.confirm({ ownerId: alice, noteId: note.id, attachmentId: attachment.id });
    expect(aliceEvents).toHaveLength(1);

    // Removing a ready Attachment emits attachment.removed for Alice only.
    await service.remove({ ownerId: alice, noteId: note.id, attachmentId: attachment.id });
    expect(aliceEvents).toHaveLength(2);
    expect(aliceEvents[1]).toEqual({
      type: 'attachment.removed',
      ownerId: alice,
      noteId: note.id,
      attachmentId: attachment.id,
    });
    expect(bobEvents).toEqual([]);

    // Removing an unconfirmed Pending Attachment must NOT emit attachment.removed.
    const pendingOnly = await service.presign({
      ownerId: alice,
      noteId: note.id,
      filename: 'abandoned.txt',
      contentType: 'text/plain',
      sizeBytes: 3,
    });
    await service.remove({
      ownerId: alice,
      noteId: note.id,
      attachmentId: pendingOnly.attachment.id,
    });
    expect(aliceEvents).toHaveLength(2);

    // Note Version stays 1 (ADR 0010).
    expect((await noteService.get({ ownerId: alice, id: note.id })).version).toBe(1);
  });
});
