import { afterEach, describe, expect, test } from 'bun:test';

import { LocalTokenManager } from '../../../platform/auth/local-token-manager';
import {
  createTestConfig,
  parseJsonResponse,
  type RunningTestServer,
  startTestServer,
} from '../../../test/http-test-helper';
import {
  buildAttachmentStorageKey,
  parseAttachmentId,
} from '../../attachment/domain/attachment.model';
import { MemoryObjectStorage } from '../../attachment/domain/object-storage.port';
import {
  attachmentResponseSchema,
  presignAttachmentResponseSchema,
} from '../../attachment/presentation/attachment.dto';
import { InMemoryNoteEventBus } from '../domain/note-event.bus';
import { type NoteImportJob, parseNoteImportJobId } from '../domain/note-import.model';
import type { NoteImportEventSource } from '../domain/note-import.repository';
import { parseNoteId, parseOwnerId } from '../domain/note.model';

import { noteEventSchema, noteResponseSchema } from './note.dto';

interface ParsedSseEvent {
  readonly event: string | undefined;
  readonly data: string;
}

interface StreamReader {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>;
  cancel(): Promise<void>;
}

class SseTestClient {
  private readonly reader: StreamReader;
  private readonly decoder = new TextDecoder();
  private buffer = '';
  private readonly queue: ParsedSseEvent[] = [];
  private readonly eventWaiters: Array<(event: ParsedSseEvent) => void> = [];
  private readonly endWaiters: Array<() => void> = [];
  private readonly quietObservers = new Set<(event: ParsedSseEvent) => void>();
  private readonly pumpDone: Promise<void>;
  private ended = false;

  constructor(
    readonly response: Response,
    private readonly abortController: AbortController,
  ) {
    if (!response.body) {
      throw new Error('SSE response has no body stream');
    }
    this.reader = response.body.getReader();
    this.pumpDone = this.pump();
  }

  private async pump(): Promise<void> {
    try {
      while (true) {
        const result = await this.reader.read();
        if (result.done) {
          break;
        }
        this.buffer += this.decoder.decode(result.value, { stream: true }).replaceAll('\r\n', '\n');
        this.drainBuffer();
      }
    } catch {
      // Aborted or closed stream exits the pump cleanly.
    } finally {
      this.ended = true;
      for (const resolveEnd of this.endWaiters.splice(0)) {
        resolveEnd();
      }
    }
  }

  private enqueueEvent(event: ParsedSseEvent): void {
    for (const observer of this.quietObservers) {
      observer(event);
    }
    const waiter = this.eventWaiters.shift();
    if (waiter) {
      waiter(event);
      return;
    }
    this.queue.push(event);
  }

  async nextEvent(timeoutMs = 3_000): Promise<ParsedSseEvent> {
    const queued = this.queue.shift();
    if (queued) {
      return queued;
    }
    if (this.ended) {
      throw new Error('SSE stream ended before expected event arrived');
    }

    return new Promise<ParsedSseEvent>((resolve, reject) => {
      const onEvent = (event: ParsedSseEvent): void => {
        cleanup();
        resolve(event);
      };
      const onEnd = (): void => {
        cleanup();
        reject(new Error('SSE stream ended before expected event arrived'));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for SSE event after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      const cleanup = (): void => {
        clearTimeout(timer);
        const eventIdx = this.eventWaiters.indexOf(onEvent);
        if (eventIdx !== -1) {
          this.eventWaiters.splice(eventIdx, 1);
        }
        const endIdx = this.endWaiters.indexOf(onEnd);
        if (endIdx !== -1) {
          this.endWaiters.splice(endIdx, 1);
        }
      };

      this.eventWaiters.push(onEvent);
      this.endWaiters.push(onEnd);
    });
  }

  async expectNoEvent(durationMs = 200): Promise<void> {
    if (this.queue.length > 0) {
      throw new Error(`Unexpected queued SSE event: ${JSON.stringify(this.queue[0])}`);
    }
    if (this.ended) {
      return;
    }

    return new Promise<void>((resolve, reject) => {
      const onUnexpected = (event: ParsedSseEvent): void => {
        cleanup();
        reject(new Error(`Unexpected SSE event delivered: ${JSON.stringify(event)}`));
      };
      const onEnd = (): void => {
        cleanup();
        resolve();
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, durationMs);
      timer.unref?.();

      const cleanup = (): void => {
        clearTimeout(timer);
        this.quietObservers.delete(onUnexpected);
        const endIdx = this.endWaiters.indexOf(onEnd);
        if (endIdx !== -1) {
          this.endWaiters.splice(endIdx, 1);
        }
      };

      this.quietObservers.add(onUnexpected);
      this.endWaiters.push(onEnd);
    });
  }

  async close(): Promise<void> {
    this.abortController.abort();
    await this.reader.cancel().catch(() => {});
    await this.pumpDone;
  }

  private drainBuffer(): void {
    while (true) {
      const separatorIndex = this.buffer.indexOf('\n\n');
      if (separatorIndex === -1) {
        return;
      }
      const rawBlock = this.buffer.slice(0, separatorIndex);
      this.buffer = this.buffer.slice(separatorIndex + 2);

      let eventName: string | undefined;
      const dataLines: string[] = [];
      for (const line of rawBlock.split('\n')) {
        if (line === '' || line.startsWith(':')) {
          continue;
        }
        if (line.startsWith('event:')) {
          eventName = line.slice('event:'.length).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice('data:'.length).trimStart());
        }
      }
      if (dataLines.length > 0) {
        this.enqueueEvent({ event: eventName, data: dataLines.join('\n') });
      }
    }
  }
}

async function openSse(
  baseUrl: string,
  token: string,
  extraHeaders: Record<string, string> = {},
): Promise<SseTestClient> {
  const abortController = new AbortController();
  const response = await fetch(`${baseUrl}/api/v1/notes/events`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
      ...extraHeaders,
    },
    signal: abortController.signal,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  return new SseTestClient(response, abortController);
}

describe('GET /api/v1/notes/events (SSE Note Events)', () => {
  let server: RunningTestServer | undefined;
  const openClients: SseTestClient[] = [];

  afterEach(async () => {
    for (const client of openClients.splice(0)) {
      await client.close();
    }
    if (server) {
      await server.close();
      server = undefined;
    }
  });

  test('streams Note Events only to the authenticated Owner', async () => {
    const cfg = createTestConfig();
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    server = await startTestServer({ cfg, tokenManager });

    const ownerAToken = (await tokenManager.issue({ userId: 'owner-a' })).accessToken;
    const ownerBToken = (await tokenManager.issue({ userId: 'owner-b' })).accessToken;

    const ownerADevice1 = await openSse(server.baseUrl, ownerAToken);
    const ownerADevice2 = await openSse(server.baseUrl, ownerAToken);
    const ownerBDevice = await openSse(server.baseUrl, ownerBToken);
    openClients.push(ownerADevice1, ownerADevice2, ownerBDevice);

    // Owner A creates a Note -> both of Owner A's devices receive note.created; Owner B gets nothing.
    const createRes = await fetch(`${server.baseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Owner A private note', body: 'Initial body' }),
    });
    expect(createRes.status).toBe(201);
    const created = await parseJsonResponse(createRes, noteResponseSchema);

    const [createdA1, createdA2] = await Promise.all([
      ownerADevice1.nextEvent(),
      ownerADevice2.nextEvent(),
    ]);
    expect(createdA1.event).toBe('note.created');
    expect(createdA2.event).toBe('note.created');
    expect(noteEventSchema.parse(JSON.parse(createdA1.data))).toEqual({
      type: 'note.created',
      note: created,
    });
    expect(noteEventSchema.parse(JSON.parse(createdA2.data))).toEqual({
      type: 'note.created',
      note: created,
    });

    // Owner A updates the Note -> both of Owner A's devices receive note.updated with Version 2.
    const updateRes = await fetch(`${server.baseUrl}/api/v1/notes/${created.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${ownerAToken}`,
        'Content-Type': 'application/json',
        'If-Match': '"1"',
      },
      body: JSON.stringify({ title: 'Owner A updated note', body: 'Updated body' }),
    });
    expect(updateRes.status).toBe(200);
    const updated = await parseJsonResponse(updateRes, noteResponseSchema);
    expect(updated.version).toBe(2);

    const [updatedA1, updatedA2] = await Promise.all([
      ownerADevice1.nextEvent(),
      ownerADevice2.nextEvent(),
    ]);
    expect(updatedA1.event).toBe('note.updated');
    expect(noteEventSchema.parse(JSON.parse(updatedA1.data))).toEqual({
      type: 'note.updated',
      note: updated,
    });
    expect(noteEventSchema.parse(JSON.parse(updatedA2.data))).toEqual({
      type: 'note.updated',
      note: updated,
    });

    // Owner A deletes the Note -> both of Owner A's devices receive note.deleted.
    const deleteRes = await fetch(`${server.baseUrl}/api/v1/notes/${created.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    expect(deleteRes.status).toBe(204);

    const [deletedA1, deletedA2] = await Promise.all([
      ownerADevice1.nextEvent(),
      ownerADevice2.nextEvent(),
    ]);
    expect(deletedA1.event).toBe('note.deleted');
    expect(noteEventSchema.parse(JSON.parse(deletedA1.data))).toEqual({
      type: 'note.deleted',
      note_id: created.id,
    });
    expect(noteEventSchema.parse(JSON.parse(deletedA2.data))).toEqual({
      type: 'note.deleted',
      note_id: created.id,
    });

    // Owner B must never receive any of Owner A's Note Events.
    await ownerBDevice.expectNoEvent(150);

    // Conversely, Owner B's own mutation reaches Owner B and never Owner A.
    const ownerBCreateRes = await fetch(`${server.baseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerBToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Owner B note' }),
    });
    expect(ownerBCreateRes.status).toBe(201);
    const ownerBNote = await parseJsonResponse(ownerBCreateRes, noteResponseSchema);

    const eventB = await ownerBDevice.nextEvent();
    expect(noteEventSchema.parse(JSON.parse(eventB.data))).toEqual({
      type: 'note.created',
      note: ownerBNote,
    });
    await ownerADevice1.expectNoEvent(150);
  });

  test('rejects unauthenticated SSE connections with 401', async () => {
    server = await startTestServer();
    const res = await fetch(`${server.baseUrl}/api/v1/notes/events`, {
      headers: { Accept: 'text/event-stream' },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('Bearer');
  });

  test('does not replay missed Note Events when reconnecting with Last-Event-ID', async () => {
    const cfg = createTestConfig();
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    server = await startTestServer({ cfg, tokenManager });
    const token = (await tokenManager.issue({ userId: 'owner-a' })).accessToken;

    // Create a Note while no SSE stream is connected.
    const createRes = await fetch(`${server.baseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Created while disconnected' }),
    });
    expect(createRes.status).toBe(201);

    // Reconnect with Last-Event-ID: server has no replay store and sends no historical events.
    const stream = await openSse(server.baseUrl, token, { 'Last-Event-ID': '1' });
    openClients.push(stream);
    await stream.expectNoEvent(150);
  });

  test('keeps SSE streams open beyond WRITE_TIMEOUT and unsubscribes on disconnect', async () => {
    const cfg = createTestConfig({ writeTimeoutMs: 120 });
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    const eventBus = new InMemoryNoteEventBus();
    server = await startTestServer({ cfg, tokenManager, noteEventBus: eventBus });
    const token = (await tokenManager.issue({ userId: 'owner-a' })).accessToken;

    const stream = await openSse(server.baseUrl, token);
    openClients.push(stream);
    expect(eventBus.subscriberCount()).toBe(1);

    // Wait longer than WRITE_TIMEOUT (120ms) and verify the stream is still alive and receiving events.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const createRes = await fetch(`${server.baseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'After write timeout' }),
    });
    expect(createRes.status).toBe(201);
    const created = await parseJsonResponse(createRes, noteResponseSchema);

    const received = await stream.nextEvent();
    expect(noteEventSchema.parse(JSON.parse(received.data))).toEqual({
      type: 'note.created',
      note: created,
    });

    await stream.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(eventBus.subscriberCount()).toBe(0);
  });

  test('streams attachment.added, attachment.removed, and import.finished only to the authenticated Owner', async () => {
    const cfg = createTestConfig();
    const tokenManager = new LocalTokenManager({
      secret: cfg.jwtSecret,
      issuer: cfg.jwtIssuer,
      ttlMs: cfg.jwtTtlMs,
    });
    const objectStorage = new MemoryObjectStorage();
    const eventBus = new InMemoryNoteEventBus();
    let emitImportFinished: ((job: NoteImportJob) => void) | undefined;
    const fakeImportSource: NoteImportEventSource = {
      start: async (onJobFinished) => {
        emitImportFinished = onJobFinished;
      },
      stop: async () => {
        emitImportFinished = undefined;
      },
    };
    server = await startTestServer({
      cfg,
      tokenManager,
      objectStorage,
      noteEventBus: eventBus,
      noteImportEventSource: fakeImportSource,
    });

    const ownerAToken = (await tokenManager.issue({ userId: 'owner-a' })).accessToken;
    const ownerBToken = (await tokenManager.issue({ userId: 'owner-b' })).accessToken;

    const ownerADevice = await openSse(server.baseUrl, ownerAToken);
    const ownerBDevice = await openSse(server.baseUrl, ownerBToken);
    openClients.push(ownerADevice, ownerBDevice);

    // Owner A creates a Note (consume note.created).
    const createRes = await fetch(`${server.baseUrl}/api/v1/notes`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerAToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Attachment host', body: 'v1' }),
    });
    expect(createRes.status).toBe(201);
    const note = await parseJsonResponse(createRes, noteResponseSchema);
    expect((await ownerADevice.nextEvent()).event).toBe('note.created');

    // Presigning a Pending Attachment must NOT emit a Note Event.
    const presignRes = await fetch(
      `${server.baseUrl}/api/v1/notes/${note.id}/attachments/presign`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerAToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'diagram.png',
          content_type: 'image/png',
          size_bytes: 4,
        }),
      },
    );
    expect(presignRes.status).toBe(201);
    const presigned = await parseJsonResponse(presignRes, presignAttachmentResponseSchema);
    await ownerADevice.expectNoEvent(100);

    // Upload bytes and confirm -> streams attachment.added only to Owner A.
    const storageKey = buildAttachmentStorageKey(
      parseNoteId(note.id),
      parseAttachmentId(presigned.attachment.id),
    );
    objectStorage.putObject(storageKey, {
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      contentType: 'image/png',
    });
    const confirmRes = await fetch(
      `${server.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/confirm`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerAToken}` },
      },
    );
    expect(confirmRes.status).toBe(200);
    const confirmed = await parseJsonResponse(confirmRes, attachmentResponseSchema);

    const addedFrame = await ownerADevice.nextEvent();
    expect(addedFrame.event).toBe('attachment.added');
    expect(noteEventSchema.parse(JSON.parse(addedFrame.data))).toEqual({
      type: 'attachment.added',
      attachment: confirmed,
    });
    await ownerBDevice.expectNoEvent(100);

    // Confirming again is idempotent and must NOT emit a duplicate attachment.added event.
    const confirmAgainRes = await fetch(
      `${server.baseUrl}/api/v1/notes/${note.id}/attachments/${presigned.attachment.id}/confirm`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerAToken}` },
      },
    );
    expect(confirmAgainRes.status).toBe(200);
    await ownerADevice.expectNoEvent(100);

    // Deleting the ready Attachment via HTTP streams attachment.removed only to Owner A.
    const removeRes = await fetch(
      `${server.baseUrl}/api/v1/notes/${note.id}/attachments/${confirmed.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerAToken}` },
      },
    );
    expect(removeRes.status).toBe(204);
    const removedFrame = await ownerADevice.nextEvent();
    expect(removedFrame.event).toBe('attachment.removed');
    expect(noteEventSchema.parse(JSON.parse(removedFrame.data))).toEqual({
      type: 'attachment.removed',
      note_id: note.id,
      attachment_id: confirmed.id,
    });
    await ownerBDevice.expectNoEvent(100);

    // import.finished bridged from NoteImportEventSource streams only to the job's Owner.
    const finishedAt = new Date('2026-12-21T12:00:05Z');
    const finishedJob: NoteImportJob = {
      id: parseNoteImportJobId('770e8400-e29b-41d4-a716-446655440000'),
      ownerId: parseOwnerId('owner-a'),
      status: 'completed',
      totalItems: 3,
      importedCount: 3,
      errorMessage: '',
      createdAt: new Date('2026-12-21T12:00:00Z'),
      startedAt: new Date('2026-12-21T12:00:01Z'),
      completedAt: finishedAt,
      updatedAt: finishedAt,
    };
    emitImportFinished?.(finishedJob);

    const importFrame = await ownerADevice.nextEvent();
    expect(importFrame.event).toBe('import.finished');
    expect(noteEventSchema.parse(JSON.parse(importFrame.data))).toEqual({
      type: 'import.finished',
      job: {
        id: '770e8400-e29b-41d4-a716-446655440000',
        owner_id: 'owner-a',
        status: 'completed',
        total_items: 3,
        imported_count: 3,
        created_at: '2026-12-21T12:00:00Z',
        started_at: '2026-12-21T12:00:01Z',
        completed_at: '2026-12-21T12:00:05Z',
        updated_at: '2026-12-21T12:00:05Z',
      },
    });
    await ownerBDevice.expectNoEvent(100);
  });
});
