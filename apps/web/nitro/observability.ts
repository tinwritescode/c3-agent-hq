import { definePlugin, HTTPError } from 'nitro';

import { flushServer, reportOnServer } from '../src/observability/server.server';

const FLUSH_TIMEOUT_MS = 2000;

/** Reports what nothing in the app caught, and sends what is left before the process ends. */
export default definePlugin((nitro) => {
  nitro.hooks.hook('error', (error) => {
    // An HTTPError is an answer to the client, such as a 404 for a missing asset, until it is a 5xx.
    if (!(HTTPError.isError(error) && error.status < 500 && !error.unhandled)) {
      void reportOnServer(error);
    }
  });
  nitro.hooks.hook('close', () => flushServer(FLUSH_TIMEOUT_MS));
});
