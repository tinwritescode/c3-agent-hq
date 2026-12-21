import { expect, test } from 'vitest';

import { publicEnvSchema } from '../env/schema';

import { contentSecurityPolicy } from './csp';
import { cspSourcesOf } from './csp-sources';

const API = { PUBLIC_API_URL: 'https://api.example.com/base' };
// "clerk.example.com$" in base64
const CLERK = { PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_live_Y2xlcmsuZXhhbXBsZS5jb20k' };

function directives(
  environment: Record<string, string>,
  isDevServer = false,
): Record<string, string> {
  const policy = contentSecurityPolicy({
    nonce: 'abc',
    features: cspSourcesOf(publicEnvSchema.parse(environment)),
    isDevServer,
  });
  return Object.fromEntries(
    policy.split('; ').map((directive) => {
      const [name = '', ...sources] = directive.split(' ');
      return [name, sources.join(' ')];
    }),
  );
}

test('with only the API, everything else must come from the app itself', () => {
  expect(directives(API)).toEqual({
    'default-src': "'self'",
    'script-src': "'nonce-abc' 'strict-dynamic'",
    'style-src': "'self' 'nonce-abc'",
    'connect-src': "'self' https://api.example.com",
    'worker-src': "'self'",
    'object-src': "'none'",
    'base-uri': "'none'",
    'form-action': "'self'",
    'frame-ancestors': "'none'",
  });
});

test('a Clerk key opens what Clerk documents, on the host inside the key', () => {
  expect(directives({ ...API, ...CLERK })).toMatchObject({
    'script-src': "'nonce-abc' 'strict-dynamic'",
    'connect-src':
      "'self' https://api.example.com https://clerk.example.com https://*.protect.clerk.com:*",
    'frame-src': "'self' https://challenges.cloudflare.com https://*.protect.clerk.com",
    'img-src': "'self' https://img.clerk.com",
    'worker-src': "'self' blob:",
  });
});

test('a Sentry DSN opens connect-src for its origin only, without credentials or path', () => {
  expect(
    directives({ ...API, PUBLIC_SENTRY_DSN: 'https://public@o1.ingest.sentry.example/42' }),
  ).toEqual({
    ...directives(API),
    'connect-src': "'self' https://api.example.com https://o1.ingest.sentry.example",
  });
});

test('a storage URL opens connect-src and img-src for its origin only', () => {
  expect(
    directives({ ...API, PUBLIC_STORAGE_URL: 'https://storage.example.com/c3-attachments' }),
  ).toEqual({
    ...directives(API),
    'connect-src': "'self' https://api.example.com https://storage.example.com",
    'img-src': "'self' https://storage.example.com",
  });
});

test('inline styles lose the nonce, or browsers would ignore the permission', () => {
  expect(directives({ ...API, ...CLERK })['style-src']).toBe("'self' 'unsafe-inline'");
});

test('the dev server may add styles, but no other script', () => {
  expect(directives(API, true)).toEqual({
    ...directives(API),
    'style-src': "'self' 'unsafe-inline'",
  });
});

test.each([
  ['a secret key', CLERK.PUBLIC_CLERK_PUBLISHABLE_KEY.replace('pk_', 'sk_')],
  // "clerk.example.com; script-src *$"
  ['a key that would add a directive', 'pk_live_Y2xlcmsuZXhhbXBsZS5jb207IHNjcmlwdC1zcmMgKiQ='],
])('%s stops the server from starting', (_case, key) => {
  expect(() => publicEnvSchema.parse({ ...API, PUBLIC_CLERK_PUBLISHABLE_KEY: key })).toThrow(
    /PUBLIC_CLERK_PUBLISHABLE_KEY/,
  );
});
