import { exportNotesCsv } from '@c3/api-contract';
import type { ApiClient } from '@c3/web-data-access/api-client';

import { CsvRowCounter } from './csv-row-counter';
import {
  type ExportCompletedFile,
  type ExportFileSink,
  openExportFileSink,
} from './export-file-sink';

export const DEFAULT_EXPORT_FILENAME = 'notes.csv';

export interface NoteExportProgress {
  readonly bytesReceived: number;
  readonly totalBytes: number | null;
  readonly rowsReceived: number;
}

export type StreamNoteExportResult =
  | {
      readonly kind: 'completed';
      readonly file: ExportCompletedFile;
      readonly filename: string;
      readonly bytesReceived: number;
      readonly rowsReceived: number;
    }
  | { readonly kind: 'cancelled' };

export interface StreamNoteExportOptions {
  readonly client: ApiClient;
  readonly signal: AbortSignal;
  readonly onProgress?: (progress: NoteExportProgress) => void;
  readonly openSink?: () => Promise<ExportFileSink>;
}

/**
 * Streams `GET /api/v1/notes/export.csv` with `parseAs: 'stream'` and writes each chunk directly
 * to a disk-backed sink without buffering the whole CSV in memory. Aborting `signal` cancels the
 * HTTP request, unblocks the reader, and deletes any partial file.
 */
export async function streamNoteExport({
  client,
  signal,
  onProgress,
  openSink = openExportFileSink,
}: StreamNoteExportOptions): Promise<StreamNoteExportResult> {
  if (signal.aborted) {
    return { kind: 'cancelled' };
  }

  let sink: ExportFileSink | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
  const onAbort = (): void => {
    void reader?.cancel().catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    const { response } = await exportNotesCsv({
      client,
      parseAs: 'stream',
      signal,
      throwOnError: true,
    });

    if (signal.aborted) {
      await response.body?.cancel().catch(() => {});
      return { kind: 'cancelled' };
    }

    const totalBytes = parseContentLength(response);
    const filename = parseDownloadFilename(response);
    sink = await openSink();

    if (signal.aborted) {
      await response.body?.cancel().catch(() => {});
      await sink.abort();
      return { kind: 'cancelled' };
    }

    const body = response.body;
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const rowCounter = new CsvRowCounter();
    let bytesReceived = 0;
    let rowsReceived = 0;

    if (body !== null) {
      reader = body.getReader();
      while (true) {
        if (signal.aborted) {
          break;
        }
        const { done, value } = await reader.read();
        if (signal.aborted || done) {
          break;
        }
        if (value.byteLength === 0) {
          continue;
        }
        await sink.write(value);
        bytesReceived += value.byteLength;
        rowsReceived = rowCounter.push(decoder.decode(value, { stream: true }));
        onProgress?.({ bytesReceived, totalBytes, rowsReceived });
      }
    }

    if (signal.aborted) {
      await sink.abort();
      return { kind: 'cancelled' };
    }

    rowCounter.push(decoder.decode());
    rowsReceived = rowCounter.finish();

    const file = await sink.finish();
    return {
      kind: 'completed',
      file,
      filename,
      bytesReceived,
      rowsReceived,
    };
  } catch (error: unknown) {
    await sink?.abort().catch(() => {});
    if (signal.aborted || isAbortError(error)) {
      return { kind: 'cancelled' };
    }
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (reader !== undefined) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

function parseContentLength(response: Response): number | null {
  const raw = response.headers.get('Content-Length');
  if (raw === null) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseDownloadFilename(response: Response): string {
  const disposition = response.headers.get('Content-Disposition');
  if (disposition === null) {
    return DEFAULT_EXPORT_FILENAME;
  }
  const match = /filename="([^"]+)"/i.exec(disposition);
  const candidate = match?.[1]?.trim();
  return candidate && !candidate.includes('/') && !candidate.includes('\\')
    ? candidate
    : DEFAULT_EXPORT_FILENAME;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}
