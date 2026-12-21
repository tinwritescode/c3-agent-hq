import { createIsomorphicFn } from '@tanstack/react-start';

import { publicEnvOnServer, serverEnv } from '../env/env.server';

import { apiFetch } from './server-fetch';

/** How the web server reaches the API. The browser learns its address from the page instead. */
export const serverApiConfig = createIsomorphicFn()
  .server(() => ({
    baseUrl: publicEnvOnServer().PUBLIC_API_URL,
    fetch: apiFetch(serverEnv().API_INTERNAL_URL),
  }))
  .client(() => ({}));
