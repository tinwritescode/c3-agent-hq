import type { NoteImportJobResponseDto } from '@c3/api-contract';
import {
  enqueueNoteImportMutation,
  getNoteImportJobOptions,
  getNoteImportJobQueryKey,
  listNotesQueryKey,
} from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { type ApiFailure, apiFailure } from '@c3/web-data-access/errors';
import { m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { FilePicker } from '@c3/web-ui/file-picker';
import { Label } from '@c3/web-ui/label';
import { Progress } from '@c3/web-ui/progress';
import { Textarea } from '@c3/web-ui/textarea';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ChangeEvent,
  type ComponentProps,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import {
  IMPORT_POLL_INTERVAL_MS,
  isTerminalImportStatus,
  nextImportPollInterval,
} from './import-polling';
import { clearStoredImportJobId, saveStoredImportJobId, useStoredImportJobId } from './job-storage';
import { type ImportParseResult, parseImportInput } from './parse-import-input';

const CARD = 'bg-card shadow-raised flex flex-col gap-5 rounded-2xl border p-5 sm:p-6';

export interface NoteImportProps {
  /** Job id from the URL, taking precedence over the last job saved in this browser. */
  readonly initialJobId?: string | undefined;
  /** Shown on a completed job so the route can link back to the Note list. */
  readonly completedAction?: ReactNode;
  /** Poll interval in milliseconds while the job is pending or processing. */
  readonly pollIntervalMs?: number;
  /** Notifies the route when the tracked job id changes or is cleared. */
  readonly onJobIdChange?: (jobId: string | null) => void;
}

interface RequestErrorNotice {
  readonly text: string;
  readonly requestId?: string | undefined;
}

/**
 * Starts a background Note Import Job (202 Accepted), polls its status until it completes or fails,
 * remembers the job id so returning to the page resumes tracking it, and invalidates the Note list
 * on completion.
 */
export function NoteImport({
  initialJobId,
  completedAction,
  pollIntervalMs = IMPORT_POLL_INTERVAL_MS,
  onJobIdChange,
}: NoteImportProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const textInputId = useId();
  const hintId = useId();
  const errorId = useId();

  const storedJobId = useStoredImportJobId();
  const activeJobId = initialJobId ?? storedJobId;

  const [rawInput, setRawInput] = useState('');
  const [showValidation, setShowValidation] = useState(false);
  const [fileReadFailed, setFileReadFailed] = useState(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const invalidatedJobIdRef = useRef<string | null>(null);

  const parseResult = parseImportInput(rawInput);

  const enqueueMutation = useMutation({
    ...enqueueNoteImportMutation({ client }),
    onSuccess: (job) => {
      idempotencyKeyRef.current = null;
      setRawInput('');
      setShowValidation(false);
      setFileReadFailed(false);
      queryClient.setQueryData(getNoteImportJobQueryKey({ client, path: { id: job.id } }), job);
      saveStoredImportJobId(job.id);
      onJobIdChange?.(job.id);
    },
  });

  const jobQuery = useQuery({
    ...getNoteImportJobOptions({ client, path: { id: activeJobId ?? '' } }),
    enabled: activeJobId !== null,
    // Background Note Import Jobs change while pending/processing; stop polling once terminal or errored.
    refetchInterval: (query) => nextImportPollInterval(query, pollIntervalMs),
    // Terminal jobs never change again, so focusing the tab should not poll them.
    refetchOnWindowFocus: (query) => {
      const status = query.state.data?.status;
      return status === undefined || !isTerminalImportStatus(status);
    },
    // Returning to an in-flight job must read fresh status immediately; terminal jobs stay cached.
    staleTime: (query) => {
      const status = query.state.data?.status;
      return status !== undefined && isTerminalImportStatus(status) ? Number.POSITIVE_INFINITY : 0;
    },
  });

  const job = jobQuery.data;

  useEffect(() => {
    if (job?.status === 'completed' && invalidatedJobIdRef.current !== job.id) {
      invalidatedJobIdRef.current = job.id;
      void queryClient.invalidateQueries({ queryKey: listNotesQueryKey({ client }) });
    }
  }, [client, job?.id, job?.status, queryClient]);

  const handleInputChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    setRawInput(event.target.value);
    setFileReadFailed(false);
    idempotencyKeyRef.current = null;
    if (enqueueMutation.isError) {
      enqueueMutation.reset();
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (file === undefined) {
      return;
    }
    try {
      const text = await file.text();
      setRawInput(text);
      setFileReadFailed(false);
      setShowValidation(true);
      idempotencyKeyRef.current = null;
      if (enqueueMutation.isError) {
        enqueueMutation.reset();
      }
    } catch {
      setFileReadFailed(true);
    }
  };

  const handleSubmit: NonNullable<ComponentProps<'form'>['onSubmit']> = (event) => {
    event.preventDefault();
    setShowValidation(true);
    if (parseResult.kind !== 'ok') {
      return;
    }
    idempotencyKeyRef.current ??= crypto.randomUUID();
    enqueueMutation.mutate({
      body: { items: parseResult.items },
      headers: { 'Idempotency-Key': idempotencyKeyRef.current },
    });
  };

  const handleDismissJob = (): void => {
    clearStoredImportJobId();
    onJobIdChange?.(null);
  };

  const validationMessage = showValidation ? validationMessageFor(parseResult) : null;
  const submitError = enqueueMutation.isError
    ? requestErrorFor(apiFailure(enqueueMutation.error))
    : null;
  const statusError = jobQuery.isError ? requestErrorFor(apiFailure(jobQuery.error)) : null;

  return (
    <div className="flex w-full flex-col gap-6">
      {activeJobId !== null ? (
        <section aria-labelledby="note-import-status-heading" className={CARD}>
          <div className="flex items-center justify-between gap-4">
            <h2 id="note-import-status-heading" className="text-base font-semibold">
              {m.note_import_status_heading()}
            </h2>
            <Button type="button" variant="ghost" size="sm" onClick={handleDismissJob}>
              {m.note_import_dismiss()}
            </Button>
          </div>

          <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-[1fr_auto]">
            <div>
              <dt className="text-muted-foreground text-xs">{m.note_import_job_id_label()}</dt>
              <dd className="mt-1 font-mono text-xs/6 break-all">{activeJobId}</dd>
            </div>
            {job !== undefined ? (
              <div>
                <dt className="text-muted-foreground text-xs">{m.note_import_status_label()}</dt>
                <dd className="mt-1">
                  <output aria-live="polite">
                    <Badge variant={statusBadgeFor(job.status)} dot>
                      {statusLabelFor(job.status)}
                    </Badge>
                  </output>
                </dd>
              </div>
            ) : null}
          </dl>

          {job === undefined && jobQuery.isPending ? (
            <output className="text-muted-foreground block text-sm" aria-live="polite">
              {m.note_import_loading_status()}
            </output>
          ) : null}

          {job !== undefined ? (
            <div className="flex flex-col gap-3">
              <Progress
                value={job.imported_count}
                max={Math.max(job.total_items, 1)}
                aria-label={m.note_import_progress_label()}
              />
              <p className="text-muted-foreground text-sm">
                {m.note_import_progress_summary({
                  imported: String(job.imported_count),
                  total: String(job.total_items),
                })}
              </p>

              {job.status === 'completed' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <p className="text-sm font-medium">{m.note_import_completed_notice()}</p>
                  {completedAction}
                </div>
              ) : null}

              {job.status === 'failed' ? (
                <Alert variant="destructive">
                  <AlertTitle>{m.note_import_failed_reason_label()}</AlertTitle>
                  <AlertDescription>
                    {job.error_message && job.error_message.trim() !== ''
                      ? job.error_message
                      : m.note_import_failed_unknown()}
                  </AlertDescription>
                </Alert>
              ) : null}
            </div>
          ) : null}

          {statusError !== null ? (
            <RequestErrorAlert notice={statusError}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  void jobQuery.refetch();
                }}
              >
                {m.note_import_retry()}
              </Button>
            </RequestErrorAlert>
          ) : null}
        </section>
      ) : null}

      <form
        aria-labelledby="note-import-form-heading"
        className={CARD}
        noValidate
        onSubmit={handleSubmit}
      >
        <h2 id="note-import-form-heading" className="text-base font-semibold">
          {m.note_import_form_heading()}
        </h2>

        <div className="flex flex-col gap-1.5">
          <FilePicker
            variant="dropzone"
            accept=".csv,.json,text/csv,application/json"
            label={m.note_import_file_label()}
            onChange={(event) => {
              void handleFileChange(event);
            }}
          />
          {fileReadFailed ? (
            <p role="alert" className="text-danger-foreground text-sm">
              {m.note_import_file_read_error()}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={textInputId}>{m.note_import_input_label()}</Label>
          <Textarea
            id={textInputId}
            rows={8}
            value={rawInput}
            placeholder={m.note_import_input_placeholder()}
            aria-describedby={validationMessage !== null ? `${hintId} ${errorId}` : hintId}
            aria-invalid={validationMessage !== null ? 'true' : undefined}
            className="max-h-96 min-h-44 font-mono"
            onChange={handleInputChange}
          />
          <p id={hintId} className="text-muted-foreground text-xs">
            {m.note_import_input_hint()}
          </p>
        </div>

        {parseResult.kind === 'ok' ? (
          <output className="text-muted-foreground block text-sm" aria-live="polite">
            {m.note_import_ready_count({ count: parseResult.items.length })}
          </output>
        ) : null}

        {validationMessage !== null ? (
          <p id={errorId} role="alert" className="text-danger-foreground text-sm">
            {validationMessage}
          </p>
        ) : null}

        {submitError !== null ? <RequestErrorAlert notice={submitError} /> : null}

        <div>
          <Button type="submit" disabled={enqueueMutation.isPending}>
            {enqueueMutation.isPending ? m.note_import_submitting() : m.note_import_submit()}
          </Button>
        </div>
      </form>
    </div>
  );
}

function RequestErrorAlert({
  notice,
  children,
}: {
  readonly notice: RequestErrorNotice;
  readonly children?: ReactNode;
}) {
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <p>{notice.text}</p>
        {notice.requestId !== undefined ? (
          <p className="font-mono text-xs">
            {m.note_import_error_request_id({ requestId: notice.requestId })}
          </p>
        ) : null}
        {children}
      </AlertDescription>
    </Alert>
  );
}

function statusBadgeFor(
  status: NoteImportJobResponseDto['status'],
): 'warning' | 'success' | 'destructive' {
  switch (status) {
    case 'pending':
    case 'processing':
      return 'warning';
    case 'completed':
      return 'success';
    case 'failed':
      return 'destructive';
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function statusLabelFor(status: NoteImportJobResponseDto['status']): string {
  switch (status) {
    case 'pending':
      return m.note_import_status_pending();
    case 'processing':
      return m.note_import_status_processing();
    case 'completed':
      return m.note_import_status_completed();
    case 'failed':
      return m.note_import_status_failed();
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function validationMessageFor(result: ImportParseResult): string | null {
  switch (result.kind) {
    case 'ok':
      return null;
    case 'empty':
      return m.note_import_validation_empty();
    case 'invalid':
      switch (result.reason) {
        case 'malformed-json':
          return m.note_import_validation_malformed_json();
        case 'missing-title-column':
          return m.note_import_validation_missing_title_column();
        case 'empty-batch':
          return m.note_import_validation_empty_batch();
        case 'too-many-items':
          return m.note_import_validation_too_many({ max: String(result.max) });
        case 'invalid-item':
          return m.note_import_validation_invalid_item({ index: String(result.itemIndex) });
        default: {
          const _exhaustive: never = result;
          return _exhaustive;
        }
      }
    default: {
      const _exhaustive: never = result;
      return _exhaustive;
    }
  }
}

function requestErrorFor(failure: ApiFailure | undefined): RequestErrorNotice {
  switch (failure?.kind) {
    case 'not-found':
      return { text: m.note_import_error_not_found() };
    case 'invalid':
      return { text: m.note_import_error_invalid() };
    case 'rate-limited':
      return {
        text: m.note_import_error_rate_limited({
          seconds: String(Math.max(1, Math.ceil(failure.retryAfterMs / 1000))),
        }),
      };
    case 'server':
      return { text: m.note_import_error_server(), requestId: failure.requestId };
    case 'network':
      return { text: m.note_import_error_network(), requestId: failure.requestId };
    case undefined:
    case 'unauthorized':
    case 'forbidden':
    case 'conflict':
    case 'precondition-required':
    case 'rejected':
      return {
        text: m.note_import_error_unexpected(),
        requestId: failure?.requestId,
      };
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}
