import type { NoteImportJobResponseDto } from '@c3/api-contract';

/** Poll interval while a Note Import Job is pending or processing. */
export const IMPORT_POLL_INTERVAL_MS = 1_000;

/** Whether the Note Import Job has reached a final state and will not change again. */
export function isTerminalImportStatus(status: NoteImportJobResponseDto['status']): boolean {
  switch (status) {
    case 'pending':
    case 'processing':
      return false;
    case 'completed':
    case 'failed':
      return true;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

interface PollableJobQuery {
  readonly state: {
    readonly status: 'pending' | 'error' | 'success';
    readonly data: NoteImportJobResponseDto | undefined;
  };
}

/** Stops polling once the job completes, fails, or the query ends in an error. */
export function nextImportPollInterval(
  query: PollableJobQuery,
  intervalMs: number = IMPORT_POLL_INTERVAL_MS,
): number | false {
  if (query.state.status === 'error') {
    return false;
  }
  const status = query.state.data?.status;
  if (status !== undefined && isTerminalImportStatus(status)) {
    return false;
  }
  return intervalMs;
}
