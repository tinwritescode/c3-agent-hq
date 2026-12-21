import { createIsomorphicFn } from '@tanstack/react-start';

import { serverEnv } from '../env/env.server';

import { authMode } from './auth-mode';
import { clerkTokenInBrowser } from './clerk/browser';
import { clerkTokenForRequest } from './clerk/request.server';
import { devTokenInBrowser } from './dev-token/browser';
import { devTokenForRequest } from './dev-token/request.server';

/** The signed-in Owner's Bearer token for the API, on the server and in the browser. */
export const accessToken = createIsomorphicFn()
  .server((): Promise<string | undefined> =>
    serverEnv().AUTH_MODE === 'clerk' ? clerkTokenForRequest() : devTokenForRequest(),
  )
  .client((): Promise<string | undefined> =>
    authMode() === 'clerk' ? clerkTokenInBrowser() : Promise.resolve(devTokenInBrowser()),
  );
