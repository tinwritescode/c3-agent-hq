import { createClient, createConfig, responseHeader } from '@c3/api-contract';

import { ApiError } from '../errors';
import { parseFailure } from '../errors/api-failure';

const REQUEST_ID = 'X-Request-Id';

export type ApiClient = ReturnType<typeof createClient>;

interface ApiClientOptions {
  /** Unset only in the browser until the server's configuration arrives; see `setConfig`. */
  readonly baseUrl?: string;
  /** Called for each request, so an expired token can be replaced. `undefined` sends no token. */
  readonly accessToken: () => Promise<string | undefined>;
}

/**
 * The one way to reach the API. Make one per browser tab, and one per request on the server, or one
 * Owner's token serves another. Pass it to the generated options: `listNotesOptions({ client })`.
 */
export function createApiClient({ baseUrl, accessToken }: ApiClientOptions): ApiClient {
  const client = createClient(
    createConfig({ auth: accessToken, ...(baseUrl === undefined ? {} : { baseUrl }) }),
  );

  // Chosen here rather than by the API, so a request that got no answer has an id too.
  client.interceptors.request.use((request) => {
    request.headers.set(REQUEST_ID, crypto.randomUUID());
    return request;
  });

  client.interceptors.error.use((error, response, request) => {
    // Cancelled on purpose, or thrown before there was a request: not a failure of the API.
    if (request === undefined || request.signal.aborted) {
      return error;
    }
    const sentId = request.headers.get(REQUEST_ID) ?? '';
    if (response === undefined) {
      return new ApiError({ kind: 'network', requestId: sentId }, { cause: error });
    }
    const requestId = responseHeader(response, REQUEST_ID) ?? sentId;
    return new ApiError(parseFailure({ response, body: error, requestId }));
  });

  return client;
}
