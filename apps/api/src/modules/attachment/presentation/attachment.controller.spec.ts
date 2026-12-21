import { afterEach, describe, expect, test } from 'bun:test';

import { z } from 'zod';

import { LocalTokenManager } from '../../../platform/auth/local-token-manager';
import {
  createTestConfig,
  parseJsonResponse,
  type RunningTestServer,
  startTestServer,
} from '../../../test/http-test-helper';
import { parseNoteId } from '../../note/domain/note.model';
import {
  buildAttachmentStorageKey,
  DOWNLOAD_URL_TTL_SECONDS,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_ATTACHMENTS_PER_NOTE,
  parseAttachmentId,
} from '../domain/attachment.model';
import { AttachmentService } from '../domain/attachment.service';
import { MemoryObjectStorage } from '../domain/object-storage.port';

import {
  attachmentDownloadUrlResponseSchema,
  attachmentListResponseSchema,
  attachmentResponseSchema,
  presignAttachmentResponseSchema,
} from './attachment.dto';

const noteJsonSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
});

describe('AttachmentController HTTP tests (in-memory storage adapter)', () => {
  let server: RunningTestServer | undefined;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = undefined;
    }
  });

  async function boot() {
    const cfg = createTestConfig();
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    const storage = new MemoryObjectStorage();
    server = await startTestServer({ cfg, tokenManager, objectStorage: storage });

    const aliceToken = `Bearer ${(await tokenManager.issue({ userId: 'alice', role: 'member' })).accessToken}`;
    const bobToken = `Bearer ${(await tokenManager.issue({ userId: 'bob', role: 'member' })).accessToken}`;

    const createNote = async (token: string, title = 'Attachment Note') => {
      const res = await fetch(`${server?.baseUrl}/api/v1/notes`, {
        method: 'POST',
        headers: { Authorization: token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body: 'Initial body' }),
      });
      expect(res.status).toBe(201);
      return parseJsonResponse(res, noteJsonSchema);
    };

    return { server, storage, aliceToken, bobToken, createNote };
  }

  test('adding an Attachment does not change the Note Version', async () => {
    const { server: srv, storage, aliceToken, createNote } = await boot();
    const note = await createNote(aliceToken, 'Version Check');
    expect(note.version).toBe(1);

    const presignRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'notes.txt',
        content_type: 'text/plain',
        size_bytes: 11,
      }),
    });
    expect(presignRes.status).toBe(201);
    const presigned = await parseJsonResponse(presignRes, presignAttachmentResponseSchema);
    expect(presigned.attachment.status).toBe('pending');
    expect(presigned.upload.method).toBe('PUT');
    expect(presigned.upload.headers['Content-Type']).toBe('text/plain');

    // Pending attachment does not appear in list yet.
    const listBeforeRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}/attachments`, {
      headers: { Authorization: aliceToken },
    });
    expect(listBeforeRes.status).toBe(200);
    expect((await parseJsonResponse(listBeforeRes, attachmentListResponseSchema)).items).toEqual(
      [],
    );

    const key = buildAttachmentStorageKey(
      parseNoteId(note.id),
      parseAttachmentId(presigned.attachment.id),
    );
    storage.putObject(key, {
      body: new TextEncoder().encode('hello world'),
      contentType: 'text/plain',
    });

    const confirmRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/confirm`,
      {
        method: 'POST',
        headers: { Authorization: aliceToken },
      },
    );
    expect(confirmRes.status).toBe(200);
    const confirmed = await parseJsonResponse(confirmRes, attachmentResponseSchema);
    expect(confirmed.status).toBe('ready');
    expect(confirmed.confirmed_at).not.toBeNull();

    // Verify Note Version is still 1 (ADR 0010).
    const noteRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}`, {
      headers: { Authorization: aliceToken },
    });
    expect(noteRes.status).toBe(200);
    expect(noteRes.headers.get('etag')).toBe('"1"');
    const fetchedNote = await parseJsonResponse(noteRes, noteJsonSchema);
    expect(fetchedNote.version).toBe(1);
  });

  test('issues a 5-minute presigned download URL only for ready Attachments', async () => {
    const { server: srv, storage, aliceToken, bobToken, createNote } = await boot();
    const note = await createNote(aliceToken, 'Download Test');

    const presignRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'photo.png',
        content_type: 'image/png',
        size_bytes: 8,
      }),
    });
    const presigned = await parseJsonResponse(presignRes, presignAttachmentResponseSchema);

    // Pending attachment -> 404.
    const pendingDl = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/download-url`,
      { headers: { Authorization: aliceToken } },
    );
    expect(pendingDl.status).toBe(404);

    // Upload and confirm.
    const key = buildAttachmentStorageKey(
      parseNoteId(note.id),
      parseAttachmentId(presigned.attachment.id),
    );
    storage.putObject(key, {
      body: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      contentType: 'image/png',
    });
    const confirmRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/confirm`,
      { method: 'POST', headers: { Authorization: aliceToken } },
    );
    expect(confirmRes.status).toBe(200);

    // Owner gets a 5-minute presigned download URL with Cache-Control: no-store.
    const dlRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/download-url`,
      { headers: { Authorization: aliceToken } },
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('cache-control')).toBe('no-store');
    const dl = await parseJsonResponse(dlRes, attachmentDownloadUrlResponseSchema);
    expect(dl.expires_in_seconds).toBe(DOWNLOAD_URL_TTL_SECONDS);
    expect(dl.url).toContain(key);

    // Another Owner gets 404 (BOLA isolation).
    const otherRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/download-url`,
      { headers: { Authorization: bobToken } },
    );
    expect(otherRes.status).toBe(404);
  });

  test('enforces 10 MB size, allowed types, and 10 attachments per note at presign and confirm', async () => {
    const { server: srv, storage, aliceToken, createNote } = await boot();
    const note = await createNote(aliceToken, 'Limit Checks');

    // Disallowed MIME type -> 422.
    const badTypeRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'archive.zip',
        content_type: 'application/zip',
        size_bytes: 100,
      }),
    });
    expect(badTypeRes.status).toBe(422);

    // Over 10 MB -> 422.
    const overSizeRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'large.pdf',
        content_type: 'application/pdf',
        size_bytes: MAX_ATTACHMENT_SIZE_BYTES + 1,
      }),
    });
    expect(overSizeRes.status).toBe(422);

    // Presign 11 files, upload all 11 to memory storage, confirm 10 -> 11th confirm returns 409.
    const ids: string[] = [];
    for (let i = 0; i < MAX_ATTACHMENTS_PER_NOTE + 1; i += 1) {
      const pRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`, {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: `doc-${i}.pdf`,
          content_type: 'application/pdf',
          size_bytes: 4,
        }),
      });
      expect(pRes.status).toBe(201);
      const p = await parseJsonResponse(pRes, presignAttachmentResponseSchema);
      ids.push(p.attachment.id);
      storage.putObject(
        buildAttachmentStorageKey(parseNoteId(note.id), parseAttachmentId(p.attachment.id)),
        { body: new TextEncoder().encode('%PDF'), contentType: 'application/pdf' },
      );
    }

    for (let i = 0; i < MAX_ATTACHMENTS_PER_NOTE; i += 1) {
      const cRes = await fetch(
        `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${ids[i]}/confirm`,
        { method: 'POST', headers: { Authorization: aliceToken } },
      );
      expect(cRes.status).toBe(200);
    }

    const eleventhConfirm = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${ids[MAX_ATTACHMENTS_PER_NOTE]}/confirm`,
      { method: 'POST', headers: { Authorization: aliceToken } },
    );
    expect(eleventhConfirm.status).toBe(409);

    // Subsequent presign also fails with 409.
    const twelfthPresign = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`,
      {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'extra.txt',
          content_type: 'text/plain',
          size_bytes: 4,
        }),
      },
    );
    expect(twelfthPresign.status).toBe(409);
  });

  test('rejects confirm when object is missing or violates limits', async () => {
    const { server: srv, storage, aliceToken, createNote } = await boot();
    const note = await createNote(aliceToken, 'Confirm Validation');

    const presignRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'image.webp',
        content_type: 'image/webp',
        size_bytes: 10,
      }),
    });
    const presigned = await parseJsonResponse(presignRes, presignAttachmentResponseSchema);
    const key = buildAttachmentStorageKey(
      parseNoteId(note.id),
      parseAttachmentId(presigned.attachment.id),
    );

    // Missing object -> 409 Conflict.
    const missingRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/confirm`,
      { method: 'POST', headers: { Authorization: aliceToken } },
    );
    expect(missingRes.status).toBe(409);

    // Stored object has wrong size -> 422 Unprocessable Entity.
    storage.putObject(key, { body: new Uint8Array([1, 2, 3]), contentType: 'image/webp' });
    const wrongSizeRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/confirm`,
      { method: 'POST', headers: { Authorization: aliceToken } },
    );
    expect(wrongSizeRes.status).toBe(422);

    // Stored object has wrong MIME type -> 422 Unprocessable Entity.
    storage.putObject(key, {
      body: new Uint8Array(10),
      contentType: 'application/octet-stream',
    });
    const wrongTypeRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/confirm`,
      { method: 'POST', headers: { Authorization: aliceToken } },
    );
    expect(wrongTypeRes.status).toBe(422);
  });

  test('removing an Attachment deletes it, schedules background object removal, and preserves Note Version', async () => {
    const { server: srv, storage, aliceToken, bobToken, createNote } = await boot();
    const note = await createNote(aliceToken, 'Remove Attachment Test');

    const presignRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`, {
      method: 'POST',
      headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'diagram.png',
        content_type: 'image/png',
        size_bytes: 8,
      }),
    });
    const presigned = await parseJsonResponse(presignRes, presignAttachmentResponseSchema);
    const key = buildAttachmentStorageKey(
      parseNoteId(note.id),
      parseAttachmentId(presigned.attachment.id),
    );
    storage.putObject(key, {
      body: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      contentType: 'image/png',
    });

    const confirmRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/confirm`,
      { method: 'POST', headers: { Authorization: aliceToken } },
    );
    expect(confirmRes.status).toBe(200);

    // Another Owner cannot delete Alice's Attachment (BOLA -> 404).
    const bobDeleteRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}`,
      { method: 'DELETE', headers: { Authorization: bobToken } },
    );
    expect(bobDeleteRes.status).toBe(404);
    expect(storage.getObject(key)).toBeDefined();

    // Owner deletes the Attachment -> 204 No Content.
    const deleteRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}`,
      { method: 'DELETE', headers: { Authorization: aliceToken } },
    );
    expect(deleteRes.status).toBe(204);

    // Attachment is immediately absent from the list and download-url returns 404.
    const listRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}/attachments`, {
      headers: { Authorization: aliceToken },
    });
    expect((await parseJsonResponse(listRes, attachmentListResponseSchema)).items).toEqual([]);

    const dlAfterRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/download-url`,
      { headers: { Authorization: aliceToken } },
    );
    expect(dlAfterRes.status).toBe(404);

    // Removing again returns 404.
    const secondDeleteRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}`,
      { method: 'DELETE', headers: { Authorization: aliceToken } },
    );
    expect(secondDeleteRes.status).toBe(404);

    // Note Version remains 1 (ADR 0010).
    const noteRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}`, {
      headers: { Authorization: aliceToken },
    });
    expect(noteRes.status).toBe(200);
    expect(noteRes.headers.get('etag')).toBe('"1"');
    expect((await parseJsonResponse(noteRes, noteJsonSchema)).version).toBe(1);

    // Background object cleanup removes the stored object.
    await srv.app.get(AttachmentService).drainBackgroundCleanup();
    expect(storage.getObject(key)).toBeUndefined();
  });

  test('deleting a Note removes its Attachments and deletes their objects in the background', async () => {
    const { server: srv, storage, aliceToken, createNote } = await boot();
    const note = await createNote(aliceToken, 'Delete Note Cascade Objects');

    const readyPresignRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`,
      {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'confirmed.txt',
          content_type: 'text/plain',
          size_bytes: 5,
        }),
      },
    );
    const readyPresigned = await parseJsonResponse(
      readyPresignRes,
      presignAttachmentResponseSchema,
    );
    const readyKey = buildAttachmentStorageKey(
      parseNoteId(note.id),
      parseAttachmentId(readyPresigned.attachment.id),
    );
    storage.putObject(readyKey, {
      body: new TextEncoder().encode('hello'),
      contentType: 'text/plain',
    });
    const confirmRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/${readyPresigned.attachment.id}/confirm`,
      { method: 'POST', headers: { Authorization: aliceToken } },
    );
    expect(confirmRes.status).toBe(200);

    const pendingPresignRes = await fetch(
      `${srv.baseUrl}/api/v1/notes/${note.id}/attachments/presign`,
      {
        method: 'POST',
        headers: { Authorization: aliceToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'unconfirmed.txt',
          content_type: 'text/plain',
          size_bytes: 7,
        }),
      },
    );
    const pendingPresigned = await parseJsonResponse(
      pendingPresignRes,
      presignAttachmentResponseSchema,
    );
    const pendingKey = buildAttachmentStorageKey(
      parseNoteId(note.id),
      parseAttachmentId(pendingPresigned.attachment.id),
    );
    storage.putObject(pendingKey, {
      body: new TextEncoder().encode('pending'),
      contentType: 'text/plain',
    });

    // Delete the Note via the C3 Core API endpoint.
    const deleteNoteRes = await fetch(`${srv.baseUrl}/api/v1/notes/${note.id}`, {
      method: 'DELETE',
      headers: { Authorization: aliceToken },
    });
    expect(deleteNoteRes.status).toBe(204);

    // Wait for background object cleanup to complete and verify both objects are gone.
    await srv.app.get(AttachmentService).drainBackgroundCleanup();
    expect(storage.getObject(readyKey)).toBeUndefined();
    expect(storage.getObject(pendingKey)).toBeUndefined();
  });
});
