import { createContext, type ReactNode, use } from 'react';

import type { ApiClient } from './create-api-client';

const ApiContext = createContext<ApiClient | undefined>(undefined);

interface ApiProviderProps {
  readonly client: ApiClient;
  readonly children: ReactNode;
}

export function ApiProvider({ client, children }: ApiProviderProps) {
  return <ApiContext value={client}>{children}</ApiContext>;
}

/** The client a feature passes to the generated options: `listNotesOptions({ client })`. */
export function useApiClient(): ApiClient {
  const client = use(ApiContext);
  if (client === undefined) {
    throw new Error('useApiClient needs an ApiProvider above it');
  }
  return client;
}
