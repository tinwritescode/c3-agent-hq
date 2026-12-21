import { apiFailure } from './api-error';

/**
 * Whether somebody should look at this error. False for what an Owner can cause in normal use, such
 * as an Edit Conflict or a full rate limit: the page tells the Owner, and nobody else needs to know.
 */
export function isReportable(error: unknown): boolean {
  const failure = apiFailure(error);
  if (failure === undefined) {
    // A bug of ours, unless something was cancelled on purpose.
    return !(error instanceof Error && error.name === 'AbortError');
  }
  switch (failure.kind) {
    // We forgot `If-Match`, or sent something the API does not accept at all.
    case 'precondition-required':
    case 'rejected':
    case 'server':
    case 'network':
      return true;
    case 'unauthorized':
    case 'forbidden':
    case 'not-found':
    case 'conflict':
    case 'invalid':
    case 'rate-limited':
      return false;
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}
