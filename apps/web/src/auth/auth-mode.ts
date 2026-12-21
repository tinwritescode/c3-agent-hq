import { createIsomorphicFn } from '@tanstack/react-start';

import { serverEnv } from '../env/env.server';
import type { AuthMode } from '../env/schema';

let received: AuthMode | undefined;

/** Called once per tab, with what the server sent along with the first page. */
export function receiveAuthMode(mode: AuthMode): void {
  received = mode;
}

/** How this deployment signs Owners in: `'clerk'` or `'dev-token'`. */
export const authMode = createIsomorphicFn()
  .server((): AuthMode => serverEnv().AUTH_MODE)
  .client((): AuthMode => {
    if (received === undefined) {
      throw new Error('authMode() was called before the page hydrated');
    }
    return received;
  });
