import { describe, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

import {
  CreateBucketCommand,
  DeleteBucketCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';

import { runMigrations } from '../../../platform/database/migrator';
import { PrismaService } from '../../../platform/database/prisma.service';
import { createSilentLogger } from '../../../platform/logger/logger';
import { type NoteId, parseOwnerId } from '../../note/domain/note.model';
import { MemoryNoteRepository, type NoteRepository } from '../../note/domain/note.repository';
import { NoteService } from '../../note/domain/note.service';
import { PrismaNoteRepository } from '../../note/infrastructure/prisma-note.repository';
import { DOWNLOAD_URL_TTL_SECONDS, PENDING_ATTACHMENT_TTL_MS } from '../domain/attachment.model';
import {
  type AttachmentRepository,
  MemoryAttachmentRepository,
} from '../domain/attachment.repository';
import { AttachmentService, createNoteAttachmentCleanup } from '../domain/attachment.service';
import { AttachmentObjectCleanup } from '../domain/object-cleanup-queue';

import { PrismaAttachmentRepository } from './prisma-attachment.repository';
import { S3ObjectStorage } from './s3-object-storage';

describe('S3ObjectStorage real MinIO integration', () => {
  test('presigns upload, verifies object metadata, and issues expiring private download URL against real MinIO', async () => {
    const endpoint = process.env['TEST_S3_ENDPOINT'];
    if (!endpoint) {
      return;
    }

    const accessKeyId = process.env['TEST_S3_ACCESS_KEY'] ?? 'c3-local';
    const secretAccessKey = process.env['TEST_S3_SECRET_KEY'] ?? 'c3-local-secret';
    const region = process.env['TEST_S3_REGION'] ?? 'us-east-1';
    const bucket = `c3-test-${randomBytes(6).toString('hex')}`;

    const adminClient = new S3Client({
      endpoint,
      region,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    });

    await adminClient.send(new CreateBucketCommand({ Bucket: bucket }));

    const storage = new S3ObjectStorage({
      endpoint,
      region,
      bucket,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: true,
    });

    const key = `attachments/test-note/${randomBytes(8).toString('hex')}`;
    const payload = new TextEncoder().encode('Hello from real MinIO integration test!');

    try {
      // 1. Missing object returns undefined on headObject.
      expect(await storage.headObject({ key })).toBeUndefined();

      // 2. Presign PUT and upload directly over HTTP.
      const upload = await storage.presignUpload({
        key,
        contentType: 'text/plain',
        sizeBytes: payload.byteLength,
        expiresInSeconds: 300,
      });
      expect(upload.method).toBe('PUT');
      expect(upload.headers['Content-Type']).toBe('text/plain');

      // Attempting to upload a different size than signed must be rejected by S3/MinIO.
      const wrongSizePut = await fetch(upload.url, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain' },
        body: new TextEncoder().encode('wrong'),
      });
      expect(wrongSizePut.ok).toBe(false);

      // Uploading the exact declared bytes succeeds.
      const putRes = await fetch(upload.url, {
        method: 'PUT',
        headers: upload.headers,
        body: payload,
      });
      expect(putRes.status).toBe(200);

      // 3. headObject reports the real size and content type stored in MinIO.
      const meta = await storage.headObject({ key });
      expect(meta).toEqual({
        sizeBytes: payload.byteLength,
        contentType: 'text/plain',
      });

      // 4. Bare object URL without signature is private (403 Forbidden).
      const bareUrl = `${endpoint.replace(/\/+$/, '')}/${bucket}/${key}`;
      const unauthRes = await fetch(bareUrl);
      expect(unauthRes.status).toBe(403);

      // 5. Presigned download URL (5 minutes) serves the object with inline Content-Disposition.
      const download = await storage.presignDownload({
        key,
        filename: 'hello.txt',
        contentType: 'text/plain',
        expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
      });
      expect(download.url).toContain('X-Amz-Expires=300');

      const getRes = await fetch(download.url);
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('content-type')).toContain('text/plain');
      expect(getRes.headers.get('content-disposition')).toContain('inline');
      expect(getRes.headers.get('content-disposition')).toContain('hello.txt');
      expect(await getRes.text()).toBe('Hello from real MinIO integration test!');

      // 6. Delete cleans up the stored object.
      await storage.deleteObject({ key });
      expect(await storage.headObject({ key })).toBeUndefined();
    } finally {
      await storage.deleteObject({ key }).catch(() => {});
      storage.destroy();
      await adminClient.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => {});
      adminClient.destroy();
    }
  });

  test('removes attachment objects on attachment delete, note delete, and 24-hour pending cleanup against real MinIO', async () => {
    const endpoint = process.env['TEST_S3_ENDPOINT'];
    if (!endpoint) {
      return;
    }

    const accessKeyId = process.env['TEST_S3_ACCESS_KEY'] ?? 'c3-local';
    const secretAccessKey = process.env['TEST_S3_SECRET_KEY'] ?? 'c3-local-secret';
    const region = process.env['TEST_S3_REGION'] ?? 'us-east-1';
    const bucket = `c3-cleanup-${randomBytes(6).toString('hex')}`;

    const adminClient = new S3Client({
      endpoint,
      region,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    });
    await adminClient.send(new CreateBucketCommand({ Bucket: bucket }));

    const storage = new S3ObjectStorage({
      endpoint,
      region,
      bucket,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: true,
    });

    const dbUrl = process.env['TEST_DATABASE_URL'];
    let prisma: PrismaService | undefined;
    let noteRepo: NoteRepository;
    let attachmentRepo: AttachmentRepository;

    if (dbUrl) {
      prisma = new PrismaService({
        databaseUrl: dbUrl,
        dbMaxConns: 5,
        dbMinConns: 0,
        dbMaxConnLifetimeMs: 5 * 60 * 1000,
        dbMaxConnIdleTimeMs: 60 * 1000,
        dbConnectTimeoutMs: 5_000,
      });
      await prisma.connect();
      await runMigrations({
        pool: prisma.pool,
        migrationsDir: resolve(process.cwd(), 'prisma', 'migrations'),
      });
      noteRepo = new PrismaNoteRepository(prisma);
      attachmentRepo = new PrismaAttachmentRepository(prisma);
    } else {
      noteRepo = new MemoryNoteRepository();
      attachmentRepo = new MemoryAttachmentRepository();
    }

    let currentTime = new Date('2026-12-20T00:00:00Z');
    const objectCleanup = new AttachmentObjectCleanup({
      storage,
      retryBaseDelayMs: 5,
      log: createSilentLogger(),
    });
    const noteService = new NoteService({
      repo: noteRepo,
      attachmentCleanup: createNoteAttachmentCleanup({ attachmentRepo, objectCleanup }),
      log: createSilentLogger(),
      now: () => currentTime,
    });
    const attachmentService = new AttachmentService({
      attachmentRepo,
      noteRepo,
      storage,
      objectCleanup,
      log: createSilentLogger(),
      now: () => currentTime,
    });

    const owner = parseOwnerId(`minio-cleanup-${randomBytes(4).toString('hex')}`);
    const uploadText = async (noteId: NoteId, filename: string, content: string) => {
      const body = new TextEncoder().encode(content);
      const presigned = await attachmentService.presign({
        ownerId: owner,
        noteId,
        filename,
        contentType: 'text/plain',
        sizeBytes: body.byteLength,
      });
      const putRes = await fetch(presigned.upload.url, {
        method: 'PUT',
        headers: presigned.upload.headers,
        body,
      });
      expect(putRes.status).toBe(200);
      return presigned.attachment;
    };

    const listBucketKeys = async (): Promise<string[]> => {
      const listed = await adminClient.send(new ListObjectsV2Command({ Bucket: bucket }));
      return (listed.Contents ?? [])
        .map((item) => item.Key)
        .filter((key): key is string => key !== undefined);
    };

    const noteA = await noteService.create({ ownerId: owner, title: 'Note A' });
    const noteB = await noteService.create({ ownerId: owner, title: 'Note B' });

    try {
      // 1. Removing a ready Attachment deletes its MinIO object in the background without changing Note Version.
      const attRemove = await uploadText(noteA.id, 'remove-me.txt', 'delete single attachment');
      await attachmentService.confirm({
        ownerId: owner,
        noteId: noteA.id,
        attachmentId: attRemove.id,
      });
      expect(await storage.headObject({ key: attRemove.storageKey })).toBeDefined();

      await attachmentService.remove({
        ownerId: owner,
        noteId: noteA.id,
        attachmentId: attRemove.id,
      });
      await attachmentService.drainBackgroundCleanup();
      expect(await storage.headObject({ key: attRemove.storageKey })).toBeUndefined();
      expect((await noteService.get({ ownerId: owner, id: noteA.id })).version).toBe(1);

      // 2. Pending Attachment older than 24h is removed with its MinIO object; fresh pending and ready stay.
      const stalePending = await uploadText(noteA.id, 'stale-pending.txt', 'expired pending');
      const keepReady = await uploadText(noteA.id, 'keep-ready.txt', 'keep ready');
      await attachmentService.confirm({
        ownerId: owner,
        noteId: noteA.id,
        attachmentId: keepReady.id,
      });

      currentTime = new Date(currentTime.getTime() + PENDING_ATTACHMENT_TTL_MS - 60_000);
      const freshPending = await uploadText(noteA.id, 'fresh-pending.txt', 'still fresh');

      currentTime = new Date('2026-12-21T00:05:00Z');
      const cleanup = await attachmentService.cleanupExpiredPending();
      expect(cleanup).toEqual({ removedCount: 1, failedCount: 0 });
      expect(await storage.headObject({ key: stalePending.storageKey })).toBeUndefined();
      expect(await storage.headObject({ key: keepReady.storageKey })).toBeDefined();
      expect(await storage.headObject({ key: freshPending.storageKey })).toBeDefined();

      // 3. Deleting a Note removes both its ready and pending Attachment objects from MinIO.
      const noteBReady = await uploadText(noteB.id, 'note-b-ready.txt', 'note b ready');
      await attachmentService.confirm({
        ownerId: owner,
        noteId: noteB.id,
        attachmentId: noteBReady.id,
      });
      const noteBPending = await uploadText(noteB.id, 'note-b-pending.txt', 'note b pending');
      expect(await storage.headObject({ key: noteBReady.storageKey })).toBeDefined();
      expect(await storage.headObject({ key: noteBPending.storageKey })).toBeDefined();

      await noteService.delete({ ownerId: owner, id: noteA.id });
      await noteService.delete({ ownerId: owner, id: noteB.id });
      await attachmentService.drainBackgroundCleanup();

      // Prove ZERO objects remain anywhere in the real MinIO bucket.
      expect(await listBucketKeys()).toEqual([]);
    } finally {
      if (prisma) {
        await prisma.pool.query('DELETE FROM notes WHERE owner_id = $1', [owner]).catch(() => {});
        await prisma.disconnect().catch(() => {});
      }
      const leftover = await listBucketKeys().catch(() => []);
      for (const key of leftover) {
        await storage.deleteObject({ key }).catch(() => {});
      }
      storage.destroy();
      await adminClient.send(new DeleteBucketCommand({ Bucket: bucket })).catch(() => {});
      adminClient.destroy();
    }
  });
});
