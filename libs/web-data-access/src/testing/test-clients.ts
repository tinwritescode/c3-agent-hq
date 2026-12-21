import type { QueryClient } from '@tanstack/react-query';

import { type ApiClient, createApiClient } from '../api-client';
import {
  createFeatureFlagClient,
  type FeatureFlagClient,
  type FeatureFlagOverrides,
} from '../feature-flags';
import { registerOfflineNoteMutations } from '../offline-mutations';
import { createQueryClient } from '../query-client';

/** Where the API lives in component tests. Nothing listens there; MSW answers. */
export const API_URL = 'http://api.test';

let nextTestFlagDomain = 0;

const activeTestQueryClients = new Set<QueryClient>();
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);
const nativeClearTimeout = globalThis.clearTimeout.bind(globalThis);

function isSettled(queryClient: QueryClient): boolean {
  if (queryClient.isFetching() > 0) {
    return false;
  }
  return !queryClient
    .getMutationCache()
    .getAll()
    .some((mutation) => mutation.state.status === 'pending' && !mutation.state.isPaused);
}

function waitForClientToSettle(queryClient: QueryClient, timeoutMs: number): Promise<void> {
  if (isSettled(queryClient)) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      nativeClearTimeout(timer);
      unsubscribeQueries();
      unsubscribeMutations();
      resolve();
    };
    const check = () => {
      if (isSettled(queryClient)) {
        finish();
      }
    };
    const unsubscribeQueries = queryClient.getQueryCache().subscribe(check);
    const unsubscribeMutations = queryClient.getMutationCache().subscribe(check);
    const timer = nativeSetTimeout(finish, timeoutMs);
    check();
  });
}

/**
 * Drains, cancels and clears every test QueryClient while the current test's MSW handlers are
 * still active, preventing background refetches (e.g. from `invalidateQueries`) from leaking
 * into the next test after `worker.resetHandlers()`.
 */
export async function cleanupTestQueryClients(): Promise<void> {
  const clients = [...activeTestQueryClients];
  activeTestQueryClients.clear();
  await Promise.all(
    clients.map(async (queryClient) => {
      await waitForClientToSettle(queryClient, 250);
      await queryClient.cancelQueries();
      queryClient.clear();
      queryClient.unmount();
    }),
  );
}

export interface TestClientOptions {
  /** `real` waits between retries as the app does. By default a test does not wait. */
  readonly retryDelay?: 'none' | 'real';
  /** What the app does with errors worth a look. By default a test ignores them. */
  readonly reportError?: (error: unknown) => void;
  /** Override the Bearer token provider in tests. Defaults to a signed-in test token. */
  readonly accessToken?: () => Promise<string | undefined>;
  /** Called when any query or mutation fails with 401 Unauthorized. */
  readonly onUnauthorized?: () => void;
  /** Override OpenFeature flags for this test render. */
  readonly flags?: FeatureFlagOverrides;
}

interface TestClients {
  readonly api: ApiClient;
  readonly queryClient: QueryClient;
  readonly flags: FeatureFlagClient;
}

/** The app's own clients, signed in and pointed at MSW. */
export function createTestClients({
  retryDelay = 'none',
  reportError = () => {},
  accessToken = () => Promise.resolve('test-token'),
  onUnauthorized,
  flags: flagOverrides,
}: TestClientOptions = {}): TestClients {
  const api = createApiClient({
    baseUrl: API_URL,
    accessToken,
  });
  const queryClient = createQueryClient({
    reportError,
    ...(onUnauthorized === undefined ? {} : { onUnauthorized }),
  });
  if (retryDelay === 'none') {
    const { queries, ...defaults } = queryClient.getDefaultOptions();
    queryClient.setDefaultOptions({ ...defaults, queries: { ...queries, retryDelay: 0 } });
  }
  registerOfflineNoteMutations(queryClient, api);
  activeTestQueryClients.add(queryClient);
  nextTestFlagDomain += 1;
  const flags = createFeatureFlagClient({
    domain: `c3-test-${nextTestFlagDomain}`,
    ...(flagOverrides === undefined ? {} : { flags: flagOverrides }),
  });
  return { api, queryClient, flags };
}
