import { createMiddleware } from '@tanstack/react-start';
import { setResponseHeader } from '@tanstack/react-start/server';

import { isDevServer } from '../env/build';
import { publicEnv } from '../env/public-env';

import { contentSecurityPolicy } from './csp';
import { cspSourcesOf } from './csp-sources';

/** Sends the policy with every response and hands its nonce to `router.tsx`, which renders it. */
export const cspMiddleware = createMiddleware().server(({ next }) => {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  setResponseHeader(
    'Content-Security-Policy',
    contentSecurityPolicy({ nonce, features: cspSourcesOf(publicEnv()), isDevServer }),
  );
  return next({ context: { nonce } });
});
