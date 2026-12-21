import { type ApiFailure, apiFailure } from '../errors';

export const MAX_RETRIES = 3;
const FIRST_DELAY_MS = 1000;
const LONGEST_DELAY_MS = 30_000;

export function shouldRetry(failureCount: number, error: unknown): boolean {
  // On the server a retry would hold back the whole page. The Owner gets the error page now, and
  // its button or rate-limit countdown tries again in the browser.
  if (typeof document === 'undefined') {
    return false;
  }
  const failure = apiFailure(error);
  return failure !== undefined && isTransient(failure) && failureCount < MAX_RETRIES;
}

export function retryDelay(failureCount: number, error: unknown): number {
  const failure = apiFailure(error);
  return failure?.kind === 'rate-limited'
    ? failure.retryAfterMs
    : Math.min(FIRST_DELAY_MS * 2 ** failureCount, LONGEST_DELAY_MS);
}

function isTransient(failure: ApiFailure): boolean {
  switch (failure.kind) {
    case 'server':
    case 'network':
    case 'rate-limited':
      return true;
    case 'unauthorized':
    case 'forbidden':
    case 'not-found':
    case 'conflict':
    case 'invalid':
    case 'precondition-required':
    case 'rejected':
      return false;
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}
