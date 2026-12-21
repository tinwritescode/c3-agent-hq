import { ApiError, type ApiFailure } from '@c3/web-data-access/errors';
import { createSerializationAdapter } from '@tanstack/react-router';

/** Carries an `ApiError` from the server's page to the browser; without it only the message arrives. */
export const apiErrorAdapter = createSerializationAdapter({
  key: 'c3:api-error',
  test: (value: unknown): value is ApiError => value instanceof ApiError,
  toSerializable: ({ failure }) => failure,
  fromSerializable: (failure: ApiFailure) => new ApiError(failure),
});
