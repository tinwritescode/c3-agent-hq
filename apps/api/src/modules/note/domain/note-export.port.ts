import { type Cursor, formatRfc3339Utc } from '../../../platform/pagination/pagination';

import {
  type Note,
  NoteDomainError,
  type OperationCancellation,
  type OwnerId,
  RequestAbortedError,
} from './note.model';
import type { NoteRepository } from './note.repository';

export type ExportEngineKind = 'go' | 'ts';

export interface ExportNotesCsvParams extends OperationCancellation {
  readonly ownerId: OwnerId;
  readonly requestId: string;
}

export interface NoteCsvExportStream {
  readonly engine: ExportEngineKind;
  readonly stream: ReadableStream<Uint8Array>;
}

/**
 * Consumer-owned seam for streaming note CSV exports.
 *
 * - Default standalone mode (`GO_ENGINE_URL` unset): `InProcessNoteExporter`
 *   streams directly from `NoteRepository` pages (`engine: 'ts'`).
 * - Hybrid NestJS + Go mode (`GO_ENGINE_URL` set): `GoEngineNoteExporter`
 *   streams from `go-engine` (`pgx` cursor -> `encoding/csv`, `engine: 'go'`)
 *   keeping NestJS/Bun memory O(1) and event loop unblocked.
 */
export interface NoteCsvExporter {
  exportCsv(params: ExportNotesCsvParams): Promise<NoteCsvExportStream>;
}

export const NOTE_CSV_EXPORTER_TOKEN = Symbol('NOTE_CSV_EXPORTER');

export class ExportEngineUnavailableError extends NoteDomainError {
  readonly kind = 'upstream_error' as const;
  constructor(message = 'export engine failed') {
    super(message);
    this.name = 'ExportEngineUnavailableError';
  }
}

export const NOTE_CSV_HEADERS = [
  'id',
  'owner_id',
  'title',
  'body',
  'version',
  'created_at',
  'updated_at',
] as const;

/**
 * Formats a single CSV cell per RFC 4180, matching Go's `encoding/csv.Writer`
 * byte-for-byte so `go` and `ts` export engines are wire-compatible.
 */
export function formatCsvCell(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

export function formatCsvRow(fields: readonly string[]): string {
  return `${fields.map(formatCsvCell).join(',')}\n`;
}

function noteToCsvLine(note: Note): string {
  return formatCsvRow([
    note.id,
    note.ownerId,
    note.title,
    note.body,
    String(note.version),
    formatRfc3339Utc(note.createdAtIso ?? note.createdAt),
    formatRfc3339Utc(note.updatedAtIso ?? note.updatedAt),
  ]);
}

const IN_PROCESS_EXPORT_PAGE_SIZE = 200;

/**
 * Standalone TypeScript fallback adapter for `NoteCsvExporter`.
 * Streams owner-scoped notes page-by-page using keyset cursors so standalone
 * deployments and unit tests require zero external Go process.
 */
export class InProcessNoteExporter implements NoteCsvExporter {
  constructor(private readonly repo: NoteRepository) {}

  async exportCsv(params: ExportNotesCsvParams): Promise<NoteCsvExportStream> {
    if (params.signal?.aborted) {
      throw new RequestAbortedError();
    }

    const encoder = new TextEncoder();
    const repo = this.repo;
    let cursor: Cursor | undefined;
    let wroteHeader = false;
    let done = false;

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (done) {
          controller.close();
          return;
        }
        if (params.signal?.aborted) {
          controller.error(new RequestAbortedError());
          return;
        }

        if (!wroteHeader) {
          wroteHeader = true;
          controller.enqueue(encoder.encode(formatCsvRow(NOTE_CSV_HEADERS)));
        }

        const rows = await repo.list({
          query: {
            ownerId: params.ownerId,
            fetchLimit: IN_PROCESS_EXPORT_PAGE_SIZE + 1,
            after: cursor,
          },
          signal: params.signal,
          timeoutMs: params.timeoutMs,
        });

        const hasMore = rows.length > IN_PROCESS_EXPORT_PAGE_SIZE;
        const page = hasMore ? rows.slice(0, IN_PROCESS_EXPORT_PAGE_SIZE) : rows;

        if (page.length > 0) {
          let chunk = '';
          for (const note of page) {
            chunk += noteToCsvLine(note);
          }
          controller.enqueue(encoder.encode(chunk));
        }

        const last = page[page.length - 1];
        if (!hasMore || !last) {
          done = true;
          controller.close();
          return;
        }

        cursor = {
          createdAt: last.createdAt,
          createdAtIso: formatRfc3339Utc(last.createdAtIso ?? last.createdAt),
          id: last.id,
        };
      },
    });

    return {
      engine: 'ts',
      stream,
    };
  }
}
