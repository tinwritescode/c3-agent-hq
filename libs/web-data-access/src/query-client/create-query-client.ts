import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';

import { apiFailure, isReportable } from '../errors';

import { trackRateLimits } from './rate-limit';
import { retryDelay, shouldRetry } from './retry-policy';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;

export interface QueryClientOptions {
  /** Gets every failed query and mutation somebody should look at, after the last retry. */
  readonly reportError?: (error: unknown) => void;
  /** Called when any query or mutation fails with 401 Unauthorized. */
  readonly onUnauthorized?: () => void;
}

/**
 * The one place that sets query defaults. A query that overrides one says why, next to the override.
 * Make one per browser tab, and one per request on the server.
 */
export function createQueryClient({
  reportError,
  onUnauthorized,
}: QueryClientOptions = {}): QueryClient {
  const handleError = (error: unknown): void => {
    if (apiFailure(error)?.kind === 'unauthorized') {
      onUnauthorized?.();
    }
    if (isReportable(error)) {
      reportError?.(error);
    }
  };

  const queryClient = new QueryClient({
    queryCache: new QueryCache({ onError: handleError }),
    mutationCache: new MutationCache({ onError: handleError }),
    defaultOptions: {
      queries: {
        staleTime: 30 * SECOND_MS,
        gcTime: 5 * MINUTE_MS,
        refetchOnWindowFocus: true,
        retry: shouldRetry,
        retryDelay,
      },
    },
  });
  trackRateLimits(queryClient);
  return queryClient;
}
