import { zApiProblem, type zUnprocessableEntityProblem } from '@c3/api-contract/zod';
import type { z } from 'zod';

import { retryAfterMs } from './retry-after';

type RejectedField = NonNullable<z.infer<typeof zUnprocessableEntityProblem>['errors']>[number];

/** One rejected field of a 422, as the API names it: `body.title`, `query.limit`. */
export type FieldError = Pick<RejectedField, 'location' | 'message'>;

interface Failure {
  /** The id the API logged this request under. */
  readonly requestId: string;
  /** What the API said went wrong; missing when something in front of the API answered. */
  readonly detail?: string;
}

/**
 * Every way a request to the API fails. Map it with an exhaustive `switch` on `kind`, so a new kind
 * breaks the build wherever one must be handled.
 */
export type ApiFailure =
  /** 401: sign in again. */
  | (Failure & { readonly kind: 'unauthorized' })
  /** 403 */
  | (Failure & { readonly kind: 'forbidden' })
  /** 404 */
  | (Failure & { readonly kind: 'not-found' })
  /** 412: an Edit Conflict. 409: the same, or an `Idempotency-Key` whose first request still runs. */
  | (Failure & { readonly kind: 'conflict'; readonly status: 409 | 412 })
  /** 422 */
  | (Failure & { readonly kind: 'invalid'; readonly fields: readonly FieldError[] })
  /** 428: we forgot `If-Match`, a bug in this app. */
  | (Failure & { readonly kind: 'precondition-required' })
  /** 429 */
  | (Failure & { readonly kind: 'rate-limited'; readonly retryAfterMs: number })
  /** Any other 4xx, such as 400, 413 and 415. */
  | (Failure & { readonly kind: 'rejected'; readonly status: number })
  /** 5xx, or a 408 from something in front of the API: worth another try. */
  | (Failure & { readonly kind: 'server'; readonly status: number })
  /** No answer: the API is down, the device is offline, or CORS refused. */
  | (Failure & { readonly kind: 'network' });

interface FailedResponse {
  readonly response: Response;
  readonly body: unknown;
  readonly requestId: string;
}

/** The status decides the kind, because a proxy may answer with something else than problem+json. */
export function parseFailure({ response, body, requestId }: FailedResponse): ApiFailure {
  const problem = zApiProblem.safeParse(body).data;
  const failure: Failure = {
    requestId,
    ...(problem === undefined ? {} : { detail: problem.detail }),
  };
  const { status } = response;
  switch (status) {
    case 401:
      return { ...failure, kind: 'unauthorized' };
    case 403:
      return { ...failure, kind: 'forbidden' };
    case 404:
      return { ...failure, kind: 'not-found' };
    case 409:
    case 412:
      return { ...failure, kind: 'conflict', status };
    case 422:
      return {
        ...failure,
        kind: 'invalid',
        fields: problem?.status === 422 ? fieldErrors(problem.errors) : [],
      };
    case 428:
      return { ...failure, kind: 'precondition-required' };
    case 429:
      return { ...failure, kind: 'rate-limited', retryAfterMs: retryAfterMs(response) };
    default:
      return status >= 500 || status === 408
        ? { ...failure, kind: 'server', status }
        : { ...failure, kind: 'rejected', status };
  }
}

/** Leaves out the rejected value, which may be anything the Owner typed. */
function fieldErrors(errors: readonly RejectedField[] = []): FieldError[] {
  return errors.map(({ location, message }) => ({ location, message }));
}
