import type { AppLogger } from '../../../platform/logger/logger';
import {
  ExportEngineUnavailableError,
  type ExportNotesCsvParams,
  type NoteCsvExporter,
  type NoteCsvExportStream,
} from '../domain/note-export.port';
import type { NoteImportWakeNotifier } from '../domain/note-import.repository';
import { RequestAbortedError } from '../domain/note.model';

export const GO_ENGINE_INTERNAL_SECRET_HEADER = 'X-Internal-Secret';
export const GO_ENGINE_REQUEST_ID_HEADER = 'X-Request-Id';

export interface GoEngineClientOptions {
  readonly baseUrl: string;
  readonly internalSecret: string;
  readonly timeoutMs: number;
  readonly log?: AppLogger | undefined;
  readonly fetchImpl?: typeof fetch;
}

function buildEffectiveSignal(
  requestSignal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal | undefined {
  const signals: AbortSignal[] = [];
  if (requestSignal) {
    signals.push(requestSignal);
  }
  if (timeoutMs > 0) {
    signals.push(AbortSignal.timeout(timeoutMs));
  }
  if (signals.length === 0) {
    return undefined;
  }
  if (signals.length === 1) {
    return signals[0];
  }
  return AbortSignal.any(signals);
}

/**
 * Infrastructure adapter delegating streaming CSV exports from NestJS to `go-engine`
 * over private HTTP (`GET /internal/notes/export.csv`) with:
 *   - Constant-time shared-secret auth (`X-Internal-Secret`)
 *   - Request correlation (`X-Request-Id` -> Go `slog`)
 *   - End-to-end cancellation propagation (client disconnect / REQUEST_TIMEOUT -> Go pgx query cancel)
 *   - Zero-buffer `ReadableStream` pass-through so Bun/Node memory stays O(1).
 */
export class GoEngineNoteExporter implements NoteCsvExporter {
  private readonly baseUrl: string;
  private readonly internalSecret: string;
  private readonly timeoutMs: number;
  private readonly log: AppLogger | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GoEngineClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.internalSecret = options.internalSecret;
    this.timeoutMs = options.timeoutMs;
    this.log = options.log;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async exportCsv(params: ExportNotesCsvParams): Promise<NoteCsvExportStream> {
    if (params.signal?.aborted) {
      throw new RequestAbortedError();
    }

    const url = new URL('/internal/notes/export.csv', `${this.baseUrl}/`);
    url.searchParams.set('owner_id', params.ownerId);

    const effectiveTimeoutMs =
      params.timeoutMs && params.timeoutMs > 0
        ? Math.min(params.timeoutMs, this.timeoutMs > 0 ? this.timeoutMs : params.timeoutMs)
        : this.timeoutMs;

    const signal = buildEffectiveSignal(params.signal, effectiveTimeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: 'GET',
        headers: {
          [GO_ENGINE_INTERNAL_SECRET_HEADER]: this.internalSecret,
          [GO_ENGINE_REQUEST_ID_HEADER]: params.requestId,
          Accept: 'text/csv',
        },
        signal: signal ?? null,
      });
    } catch (err: unknown) {
      if (params.signal?.aborted) {
        throw new RequestAbortedError();
      }
      this.log?.error(
        { err, request_id: params.requestId, owner_id: params.ownerId },
        'go-engine export request failed',
      );
      throw new ExportEngineUnavailableError('go-engine export request failed');
    }

    if (!response.ok || response.body === null) {
      await response.body?.cancel().catch(() => {});
      this.log?.error(
        {
          status: response.status,
          request_id: params.requestId,
          owner_id: params.ownerId,
        },
        'go-engine export returned non-2xx status',
      );
      throw new ExportEngineUnavailableError(`go-engine export returned HTTP ${response.status}`);
    }

    return {
      engine: 'go',
      stream: response.body,
    };
  }
}

/**
 * Best-effort HTTP wake-up adapter for the Go Postgres Outbox worker (`POST /internal/imports/wake`).
 * Wakes sleeping Railway Serverless containers and drops pickup latency below 5ms.
 */
export class GoEngineWakeNotifier implements NoteImportWakeNotifier {
  private readonly baseUrl: string;
  private readonly internalSecret: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GoEngineClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.internalSecret = options.internalSecret;
    this.timeoutMs = Math.min(options.timeoutMs > 0 ? options.timeoutMs : 2_000, 5_000);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async notifyNewJob(params: { readonly requestId: string }): Promise<void> {
    const url = new URL('/internal/imports/wake', `${this.baseUrl}/`);
    const response = await this.fetchImpl(url.toString(), {
      method: 'POST',
      headers: {
        [GO_ENGINE_INTERNAL_SECRET_HEADER]: this.internalSecret,
        [GO_ENGINE_REQUEST_ID_HEADER]: params.requestId,
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) {
      throw new Error(`go-engine wake returned HTTP ${response.status}`);
    }
  }
}
