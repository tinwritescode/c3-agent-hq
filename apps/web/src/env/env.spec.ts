import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

import { describe, expect, test } from 'vitest';

import { serverEnv, validateEnv } from './env.server';
import { publicEnvSchema, serverEnvSchema } from './schema';

const example = parseEnv(readFileSync(resolve(import.meta.dirname, '../../.env.example'), 'utf8'));
// "clerk.example.com$" in base64
const CLERK_PUBLISHABLE_KEY = 'pk_live_Y2xlcmsuZXhhbXBsZS5jb20k';
const CLERK_SECRET_KEY = 'sk_live_example_secret_key_for_tests';

function messageOf(act: () => void): string {
  try {
    act();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('nothing was thrown');
}

describe('.env.example', () => {
  test('passes the schema', () => {
    expect(() => {
      validateEnv(example);
    }).not.toThrow();
  });

  test('lists exactly the variables of the schema', () => {
    const variables = [publicEnvSchema, serverEnvSchema].flatMap(({ shape }) => Object.keys(shape));
    expect(Object.keys(example).toSorted()).toEqual(variables.toSorted());
  });
});

describe('validateEnv', () => {
  test('names every problem at once and keeps the values out of the message', () => {
    const message = messageOf(() => {
      validateEnv({ ...example, PUBLIC_API_URL: undefined, JWT_SECRET: 'too-short-a-secret' });
    });
    expect(message).toContain('PUBLIC_API_URL');
    expect(message).toContain('JWT_SECRET');
    expect(message).not.toContain('too-short-a-secret');
  });

  test('refuses to guess how to sign in', () => {
    expect(() => {
      validateEnv({ ...example, AUTH_MODE: undefined });
    }).toThrow(/AUTH_MODE/);
  });

  test('refuses dev-token in production', () => {
    expect(() => {
      validateEnv({ ...example, APP_ENV: 'production', AUTH_MODE: 'dev-token' });
    }).toThrow(/AUTH_MODE/);

    expect(() => {
      validateEnv({
        ...example,
        APP_ENV: undefined,
        NODE_ENV: 'production',
        AUTH_MODE: 'dev-token',
      });
    }).toThrow(/AUTH_MODE/);

    expect(() => {
      validateEnv({ ...example, VERCEL_ENV: 'production', AUTH_MODE: 'dev-token' });
    }).toThrow(/AUTH_MODE/);

    expect(() => {
      serverEnv({ ...example, APP_ENV: 'production', AUTH_MODE: 'dev-token' });
    }).toThrow(/AUTH_MODE/);
  });

  test('allows dev-token in test mode even when NODE_ENV is production', () => {
    expect(() => {
      validateEnv({ ...example, APP_ENV: 'test', NODE_ENV: 'production', AUTH_MODE: 'dev-token' });
    }).not.toThrow();
  });

  test('requires Clerk keys when AUTH_MODE is clerk, and allows production without JWT_SECRET', () => {
    const message = messageOf(() => {
      validateEnv({
        ...example,
        APP_ENV: 'production',
        AUTH_MODE: 'clerk',
        JWT_SECRET: '',
        PUBLIC_CLERK_PUBLISHABLE_KEY: '',
        CLERK_SECRET_KEY: '',
      });
    });
    expect(message).toContain('PUBLIC_CLERK_PUBLISHABLE_KEY');
    expect(message).toContain('CLERK_SECRET_KEY');
    expect(message).not.toContain('JWT_SECRET');

    expect(() => {
      validateEnv({
        ...example,
        APP_ENV: 'production',
        AUTH_MODE: 'clerk',
        JWT_SECRET: '',
        PUBLIC_CLERK_PUBLISHABLE_KEY: CLERK_PUBLISHABLE_KEY,
        CLERK_SECRET_KEY,
      });
    }).not.toThrow();
  });

  test('rejects a publishable key put in CLERK_SECRET_KEY without leaking it', () => {
    const message = messageOf(() => {
      validateEnv({
        ...example,
        AUTH_MODE: 'clerk',
        PUBLIC_CLERK_PUBLISHABLE_KEY: CLERK_PUBLISHABLE_KEY,
        CLERK_SECRET_KEY: CLERK_PUBLISHABLE_KEY,
      });
    });
    expect(message).toContain('CLERK_SECRET_KEY');
    expect(message).not.toContain(CLERK_PUBLISHABLE_KEY);
  });

  test('accepts valid PUBLIC_FEATURE_FLAGS overrides', () => {
    expect(() => {
      validateEnv({ ...example, PUBLIC_FEATURE_FLAGS: 'note-import=false' });
    }).not.toThrow();
  });

  test('rejects unknown feature flags in PUBLIC_FEATURE_FLAGS', () => {
    const unknownMessage = messageOf(() => {
      validateEnv({ ...example, PUBLIC_FEATURE_FLAGS: 'unknown-flag=true' });
    });
    expect(unknownMessage).toContain('PUBLIC_FEATURE_FLAGS');

    const invalidMessage = messageOf(() => {
      validateEnv({ ...example, PUBLIC_FEATURE_FLAGS: 'note-import=yes' });
    });
    expect(invalidMessage).toContain('PUBLIC_FEATURE_FLAGS');
  });
});
