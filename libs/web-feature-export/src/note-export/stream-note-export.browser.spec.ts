import { handleExportNotesCsv } from '@c3/api-contract/msw';
import { createTestClients, test } from '@c3/web-data-access/testing';
import { expect } from 'vitest';

import { createBlobFallbackSink, type ExportFileSink } from './export-file-sink';
import { type NoteExportProgress, streamNoteExport } from './stream-note-export';

const encoder = new TextEncoder();

test('streams chunks to the sink incrementally without buffering the whole CSV', async ({
  api,
}) => {
  let releaseSecondChunk: (() => void) | undefined;
  const secondChunkGate = new Promise<void>((resolve) => {
    releaseSecondChunk = resolve;
  });

  const chunk1 =
    'id,owner_id,title,body,version,created_at,updated_at\n' +
    '1,alice,Groceries,Milk and eggs,1,2026-12-21T00:00:00Z,2026-12-21T00:00:00Z\n';
  const chunk2 =
    '2,alice,"Ideas, ""Big""","Line 1\nLine 2",2,2026-12-21T00:01:00Z,2026-12-21T00:01:00Z\n';

  api.use(
    handleExportNotesCsv(() => {
      const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        async start(controller) {
          controller.enqueue(encoder.encode(chunk1));
          await secondChunkGate;
          controller.enqueue(encoder.encode(chunk2));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="notes.csv"',
        },
      });
    }),
  );

  const { api: client } = createTestClients();
  const abortController = new AbortController();
  const progressEvents: NoteExportProgress[] = [];

  let firstChunkProgress: (() => void) | undefined;
  const firstChunkObserved = new Promise<void>((resolve) => {
    firstChunkProgress = resolve;
  });

  let writes = 0;
  let aborted = false;
  const writtenChunks: Uint8Array<ArrayBuffer>[] = [];
  const spySink: ExportFileSink = {
    mode: 'opfs',
    async write(chunk) {
      writes += 1;
      writtenChunks.push(chunk);
    },
    async finish() {
      return {
        blob: new Blob(writtenChunks, { type: 'text/csv; charset=utf-8' }),
        mode: 'opfs',
        cleanup: async () => {},
      };
    },
    async abort() {
      aborted = true;
    },
  };

  const pending = streamNoteExport({
    client,
    signal: abortController.signal,
    openSink: async () => spySink,
    onProgress: (progress) => {
      progressEvents.push(progress);
      if (progressEvents.length === 1) {
        firstChunkProgress?.();
      }
    },
  });

  // Chunk 1 reaches the sink and updates progress BEFORE chunk 2 is even emitted by the server.
  await firstChunkObserved;
  expect(writes).toBe(1);
  expect(progressEvents).toEqual([
    {
      bytesReceived: encoder.encode(chunk1).byteLength,
      totalBytes: null,
      rowsReceived: 1,
    },
  ]);

  releaseSecondChunk?.();
  const result = await pending;
  expect(aborted).toBe(false);
  expect(result.kind).toBe('completed');
  if (result.kind !== 'completed') {
    throw new Error('expected completed export');
  }
  expect(result.filename).toBe('notes.csv');
  expect(result.rowsReceived).toBe(2);
  expect(result.bytesReceived).toBe(
    encoder.encode(chunk1).byteLength + encoder.encode(chunk2).byteLength,
  );
  expect(await result.file.blob.text()).toBe(`${chunk1}${chunk2}`);
  await result.file.cleanup();
});

test('uses the disk-backed OPFS sink in Chromium and cleans up its temporary file', async ({
  api,
}) => {
  const csv =
    'id,owner_id,title,body,version,created_at,updated_at\n' +
    '1,alice,OPFS Note,Streamed to disk,1,2026-12-21T00:00:00Z,2026-12-21T00:00:00Z\n';

  api.use(
    handleExportNotesCsv(
      () =>
        new Response(csv, {
          status: 200,
          headers: { 'Content-Type': 'text/csv; charset=utf-8' },
        }),
    ),
  );

  const { api: client } = createTestClients();
  const result = await streamNoteExport({
    client,
    signal: new AbortController().signal,
  });

  expect(result.kind).toBe('completed');
  if (result.kind !== 'completed') {
    throw new Error('expected completed export');
  }
  expect(result.file.mode).toBe('opfs');
  expect(await result.file.blob.text()).toBe(csv);
  await result.file.cleanup();
});

test('supports the Blob fallback sink when OPFS is unavailable', async ({ api }) => {
  const csv =
    'id,owner_id,title,body,version,created_at,updated_at\n1,a,T,B,1,2026-01-01,2026-01-01\n';
  api.use(
    handleExportNotesCsv(
      () =>
        new Response(csv, {
          status: 200,
          headers: { 'Content-Type': 'text/csv; charset=utf-8' },
        }),
    ),
  );

  const { api: client } = createTestClients();
  const result = await streamNoteExport({
    client,
    signal: new AbortController().signal,
    openSink: async () => createBlobFallbackSink(),
  });

  expect(result.kind).toBe('completed');
  if (result.kind !== 'completed') {
    throw new Error('expected completed export');
  }
  expect(result.file.mode).toBe('blob-fallback');
  expect(await result.file.blob.text()).toBe(csv);
});

test('aborts the sink and cancels the reader when signal aborts mid-stream', async ({ api }) => {
  const chunk1 =
    'id,owner_id,title,body,version,created_at,updated_at\n' +
    '1,alice,Partial,First chunk,1,2026-12-21T00:00:00Z,2026-12-21T00:00:00Z\n';

  api.use(
    handleExportNotesCsv(() => {
      const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) {
          controller.enqueue(encoder.encode(chunk1));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/csv; charset=utf-8' },
      });
    }),
  );

  const { api: client } = createTestClients();
  let requestSignal: AbortSignal | undefined;
  client.interceptors.request.use((request) => {
    requestSignal = request.signal;
    return request;
  });
  const abortController = new AbortController();
  let sinkAborted = false;
  let sinkFinished = false;
  let firstChunkWritten: (() => void) | undefined;
  const firstChunkObserved = new Promise<void>((resolve) => {
    firstChunkWritten = resolve;
  });

  const spySink: ExportFileSink = {
    mode: 'opfs',
    async write() {
      firstChunkWritten?.();
    },
    async finish() {
      sinkFinished = true;
      return {
        blob: new Blob([], { type: 'text/csv; charset=utf-8' }),
        mode: 'opfs',
        cleanup: async () => {},
      };
    },
    async abort() {
      sinkAborted = true;
    },
  };

  const pending = streamNoteExport({
    client,
    signal: abortController.signal,
    openSink: async () => spySink,
  });

  await firstChunkObserved;
  expect(requestSignal?.aborted).toBe(false);
  abortController.abort();

  const result = await pending;
  expect(result).toEqual({ kind: 'cancelled' });
  expect(requestSignal?.aborted).toBe(true);
  expect(sinkAborted).toBe(true);
  expect(sinkFinished).toBe(false);
});
