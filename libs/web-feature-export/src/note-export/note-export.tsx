import { useApiClient } from '@c3/web-data-access/api-client';
import { type ApiFailure, apiFailure } from '@c3/web-data-access/errors';
import { getLocale, m } from '@c3/web-i18n';
import { Button } from '@c3/web-ui/button';
import { useEffect, useRef, useState } from 'react';

import { triggerFileDownload } from './export-file-sink';
import { formatBytes } from './format-bytes';
import { streamNoteExport } from './stream-note-export';

const DEFAULT_COUNTDOWN_TICK_MS = 250;
const DEFAULT_CLEANUP_DELAY_MS = 60_000;

export interface NoteExportProps {
  /** How often the 429 countdown refreshes in milliseconds. */
  readonly countdownTickMs?: number;
  /** How long a finished OPFS file and object URL stay alive for the browser download manager. */
  readonly cleanupDelayMs?: number;
  /** Optional download handler; defaults to triggering a browser file download via object URL. */
  readonly onDownload?: (blob: Blob, filename: string) => void;
}

interface ExportErrorNotice {
  readonly text: string;
  readonly requestId?: string | undefined;
}

type ExportState =
  | { readonly status: 'idle' }
  | {
      readonly status: 'exporting';
      readonly bytesReceived: number;
      readonly totalBytes: number | null;
      readonly rowsReceived: number;
    }
  | {
      readonly status: 'completed';
      readonly bytesReceived: number;
      readonly rowsReceived: number;
    }
  | { readonly status: 'cancelled' }
  | {
      readonly status: 'rate-limited';
      readonly retryAtMs: number;
      readonly remainingSeconds: number;
    }
  | { readonly status: 'error'; readonly notice: ExportErrorNotice };

interface PendingFileCleanup {
  readonly timerId: ReturnType<typeof setTimeout>;
  readonly run: () => Promise<void>;
}

/**
 * Streams all of the Owner's Notes as an RFC 4180 CSV file without loading the full file into
 * browser memory, shows live streaming progress, lets the Owner cancel the in-flight request, and
 * shows a live countdown if the API responds with 429 Too Many Requests.
 */
export function NoteExport({
  countdownTickMs = DEFAULT_COUNTDOWN_TICK_MS,
  cleanupDelayMs = DEFAULT_CLEANUP_DELAY_MS,
  onDownload,
}: NoteExportProps) {
  const client = useApiClient();
  const [state, setState] = useState<ExportState>({ status: 'idle' });
  const abortControllerRef = useRef<AbortController | null>(null);
  const pendingCleanupRef = useRef<PendingFileCleanup | null>(null);

  const flushPendingCleanup = (): void => {
    const pending = pendingCleanupRef.current;
    if (pending === null) {
      return;
    }
    pendingCleanupRef.current = null;
    clearTimeout(pending.timerId);
    void pending.run();
  };

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const rateLimitRetryAtMs = state.status === 'rate-limited' ? state.retryAtMs : null;

  useEffect(() => {
    if (rateLimitRetryAtMs === null) {
      return undefined;
    }
    const updateRemaining = (): void => {
      const remainingSeconds = Math.max(0, Math.ceil((rateLimitRetryAtMs - Date.now()) / 1000));
      setState((current) => {
        if (current.status !== 'rate-limited' || current.retryAtMs !== rateLimitRetryAtMs) {
          return current;
        }
        if (current.remainingSeconds === remainingSeconds) {
          return current;
        }
        return { ...current, remainingSeconds };
      });
    };

    const intervalId = setInterval(updateRemaining, countdownTickMs);
    return () => {
      clearInterval(intervalId);
    };
  }, [countdownTickMs, rateLimitRetryAtMs]);

  const handleStartExport = async (): Promise<void> => {
    if (abortControllerRef.current !== null) {
      return;
    }
    flushPendingCleanup();

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setState({ status: 'exporting', bytesReceived: 0, totalBytes: null, rowsReceived: 0 });

    try {
      const result = await streamNoteExport({
        client,
        signal: controller.signal,
        onProgress: ({ bytesReceived, totalBytes, rowsReceived }) => {
          setState((current) =>
            current.status === 'exporting'
              ? { status: 'exporting', bytesReceived, totalBytes, rowsReceived }
              : current,
          );
        },
      });

      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }

      if (result.kind === 'cancelled') {
        setState({ status: 'cancelled' });
        return;
      }

      const revokeUrl =
        onDownload === undefined
          ? triggerFileDownload(result.file.blob, result.filename)
          : (onDownload(result.file.blob, result.filename), () => {});

      const runCleanup = async (): Promise<void> => {
        revokeUrl();
        await result.file.cleanup();
      };
      const timerId = setTimeout(() => {
        if (pendingCleanupRef.current?.timerId === timerId) {
          pendingCleanupRef.current = null;
        }
        void runCleanup();
      }, cleanupDelayMs);
      pendingCleanupRef.current = { timerId, run: runCleanup };

      setState({
        status: 'completed',
        bytesReceived: result.bytesReceived,
        rowsReceived: result.rowsReceived,
      });
    } catch (error: unknown) {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      const failure = apiFailure(error);
      if (failure?.kind === 'rate-limited') {
        const waitMs = Math.max(1000, failure.retryAfterMs);
        setState({
          status: 'rate-limited',
          retryAtMs: Date.now() + waitMs,
          remainingSeconds: Math.ceil(waitMs / 1000),
        });
        return;
      }
      setState({ status: 'error', notice: errorNoticeFor(failure) });
    }
  };

  const handleCancel = (): void => {
    abortControllerRef.current?.abort();
  };

  const locale = getLocale();
  const isExporting = state.status === 'exporting';
  const isCoolingDown = state.status === 'rate-limited' && state.remainingSeconds > 0;

  return (
    <section aria-label={m.note_export_region_label()} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isExporting || isCoolingDown}
          onClick={() => {
            void handleStartExport();
          }}
        >
          {isExporting ? m.note_export_exporting_button() : m.note_export_button()}
        </Button>

        {isExporting ? (
          <Button type="button" variant="ghost" size="sm" onClick={handleCancel}>
            {m.note_export_cancel()}
          </Button>
        ) : null}
      </div>

      {state.status === 'exporting' ? (
        <div className="border-border bg-card flex flex-col gap-2 rounded-lg border p-4">
          <output aria-live="polite" className="text-sm font-medium">
            {progressTextFor(state, locale)}
          </output>
          {state.totalBytes !== null ? (
            <progress
              value={state.bytesReceived}
              max={state.totalBytes}
              aria-label={m.note_export_progress_label()}
              className="accent-primary h-2 w-full overflow-hidden rounded-full"
            />
          ) : (
            <progress
              aria-label={m.note_export_progress_label()}
              className="accent-primary h-2 w-full overflow-hidden rounded-full"
            />
          )}
        </div>
      ) : null}

      {state.status === 'completed' ? (
        <output
          aria-live="polite"
          className="border-border bg-card text-muted-foreground block rounded-lg border px-4 py-3 text-sm"
        >
          {m.note_export_completed({
            count: state.rowsReceived,
            size: formatBytes(state.bytesReceived, locale),
          })}
        </output>
      ) : null}

      {state.status === 'cancelled' ? (
        <output
          aria-live="polite"
          className="border-border bg-card text-muted-foreground block rounded-lg border px-4 py-3 text-sm"
        >
          {m.note_export_cancelled()}
        </output>
      ) : null}

      {state.status === 'rate-limited' ? (
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/10 text-destructive rounded-md border p-3 text-sm"
        >
          {state.remainingSeconds > 0
            ? m.note_export_rate_limited({ seconds: state.remainingSeconds })
            : m.note_export_rate_limit_ready()}
        </div>
      ) : null}

      {state.status === 'error' ? (
        <div
          role="alert"
          className="border-destructive/40 bg-destructive/10 text-destructive rounded-md border p-3 text-sm"
        >
          <p>{state.notice.text}</p>
          {state.notice.requestId !== undefined ? (
            <p className="mt-1 font-mono text-xs">
              {m.note_export_error_request_id({ requestId: state.notice.requestId })}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function progressTextFor(
  state: Extract<ExportState, { readonly status: 'exporting' }>,
  locale: string,
): string {
  if (state.bytesReceived === 0) {
    return m.note_export_connecting();
  }
  const received = formatBytes(state.bytesReceived, locale);
  if (state.totalBytes !== null) {
    return m.note_export_progress_known_total({
      count: state.rowsReceived,
      received,
      total: formatBytes(state.totalBytes, locale),
    });
  }
  return m.note_export_progress({
    count: state.rowsReceived,
    size: received,
  });
}

function errorNoticeFor(failure: ApiFailure | undefined): ExportErrorNotice {
  switch (failure?.kind) {
    case 'unauthorized':
      return { text: m.note_export_error_unauthorized() };
    case 'server':
      return { text: m.note_export_error_server(), requestId: failure.requestId };
    case 'network':
      return { text: m.note_export_error_network(), requestId: failure.requestId };
    case undefined:
    case 'forbidden':
    case 'not-found':
    case 'conflict':
    case 'invalid':
    case 'precondition-required':
    case 'rate-limited':
    case 'rejected':
      return {
        text: m.note_export_error_unexpected(),
        requestId: failure?.requestId,
      };
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}
