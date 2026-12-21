import { apiFailure } from '@c3/web-data-access/errors';

/** How an error is tagged and grouped in Sentry. */
export function captureContext(error: unknown) {
  const failure = apiFailure(error);
  return failure === undefined
    ? {}
    : {
        // The same id is on the API's log lines and on its own Sentry events.
        tags: { request_id: failure.requestId, api_failure: failure.kind },
        // Every ApiError has the same stack, so group by what failed and on which route.
        fingerprint: ['api-failure', failure.kind, '{{ transaction }}'],
      };
}
