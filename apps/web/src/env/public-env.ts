import { createIsomorphicFn } from '@tanstack/react-start';

import { publicEnvOnServer } from './env.server';
import type { PublicEnv } from './schema';

let received: PublicEnv | undefined;

/** Called once per tab, with what the server sent along with the first page. */
export function receivePublicEnv(env: PublicEnv): void {
  received = env;
}

/**
 * The variables the browser may see. The server sends them at run time, so one build runs against
 * any API.
 */
export const publicEnv = createIsomorphicFn()
  .server((): PublicEnv => publicEnvOnServer())
  .client((): PublicEnv => {
    if (received === undefined) {
      throw new Error('publicEnv() was called before the page hydrated');
    }
    return received;
  });
