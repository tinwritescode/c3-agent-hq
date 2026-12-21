import type { ApiFailure } from './api-failure';

/** What every request made through `createApiClient` throws when it fails. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly failure: ApiFailure;

  constructor(failure: ApiFailure, options?: ErrorOptions) {
    // Never the API's own words: messages go to Sentry, and a `detail` may quote what the Owner typed.
    super(`the request failed: ${failure.kind}`, options);
    this.failure = failure;
  }
}

/**
 * Reads the failure from a query's or mutation's error. The generated options type that error as the
 * problem body; at run time it is an `ApiError`. Undefined means the bug is ours, not the API's.
 */
export function apiFailure(error: unknown): ApiFailure | undefined {
  return error instanceof ApiError ? error.failure : undefined;
}
