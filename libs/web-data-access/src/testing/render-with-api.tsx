import { QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, Suspense } from 'react';
import { render } from 'vitest-browser-react';

import { ApiProvider } from '../api-client';
import { FeatureFlagProvider } from '../feature-flags';

import { createTestClients, type TestClientOptions } from './test-clients';

/** Renders a component with the app's own API client, feature flags and query defaults. */
export function renderWithApi(
  children: ReactNode,
  options?: TestClientOptions,
): ReturnType<typeof render> {
  const { api, queryClient, flags } = createTestClients(options);
  return render(
    <QueryClientProvider client={queryClient}>
      <FeatureFlagProvider client={flags}>
        <ApiProvider client={api}>
          <Suspense>{children}</Suspense>
        </ApiProvider>
      </FeatureFlagProvider>
    </QueryClientProvider>,
  );
}
