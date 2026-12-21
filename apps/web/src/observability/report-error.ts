import { createIsomorphicFn } from '@tanstack/react-start';

import { reportInBrowser } from './browser';
import { reportOnServer } from './server.server';

/**
 * Sends an error to Sentry from wherever the app runs. Failed queries and mutations, uncaught errors
 * and errors a route throws already get here by themselves; call it only for an error you catch.
 */
export const reportError = createIsomorphicFn()
  .server((error: unknown): void => {
    void reportOnServer(error);
  })
  .client((error: unknown): void => {
    reportInBrowser(error);
  });
