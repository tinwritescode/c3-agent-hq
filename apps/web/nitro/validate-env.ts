import { definePlugin } from 'nitro';

import { validateEnv } from '../src/env/env.server';

/** Runs once when the server starts: a missing variable stops it, instead of failing a request. */
export default definePlugin(() => {
  validateEnv();
});
