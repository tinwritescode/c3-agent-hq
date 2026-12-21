import { jwtVerify } from 'jose';
import { describe, expect, test } from 'vitest';

import { devTokenExpiresAt, signDevToken, verifyDevToken } from './dev-token';

const SECRET = 'a-secret-of-at-least-thirty-two-bytes';
const options = { secret: SECRET, issuer: 'c3-api', ownerId: 'owner-1', ttlSeconds: 600 };

describe('signDevToken', () => {
  test('signs what the API verifies: HS256, the issuer and the Owner as subject', async () => {
    const token = await signDevToken(options);
    const { payload } = await jwtVerify(token, new TextEncoder().encode(SECRET), {
      algorithms: ['HS256'],
      issuer: 'c3-api',
    });
    expect(payload.sub).toBe('owner-1');
  });
});

describe('verifyDevToken', () => {
  test('returns the Owner id for a valid token', async () => {
    const token = await signDevToken(options);
    expect(await verifyDevToken({ token, secret: SECRET, issuer: 'c3-api' })).toBe('owner-1');
  });

  test('rejects an expired token, a wrong secret, a wrong issuer, or garbage', async () => {
    const valid = await signDevToken(options);
    const expired = await signDevToken({ ...options, ttlSeconds: -10 });

    expect(
      await verifyDevToken({ token: expired, secret: SECRET, issuer: 'c3-api' }),
    ).toBeUndefined();
    expect(
      await verifyDevToken({
        token: valid,
        secret: 'another-secret-of-thirty-two-bytes',
        issuer: 'c3-api',
      }),
    ).toBeUndefined();
    expect(
      await verifyDevToken({ token: valid, secret: SECRET, issuer: 'other-issuer' }),
    ).toBeUndefined();
    expect(
      await verifyDevToken({ token: 'not-a-jwt', secret: SECRET, issuer: 'c3-api' }),
    ).toBeUndefined();
  });
});

describe('devTokenExpiresAt', () => {
  test('reads when the token stops working', async () => {
    const inTenMinutes = Date.now() + 600_000;
    const expiresAt = devTokenExpiresAt(await signDevToken(options));
    expect(Math.abs(expiresAt - inTenMinutes)).toBeLessThan(2000);
  });

  test('treats anything that is not a token as expired', () => {
    expect(devTokenExpiresAt('not a token')).toBe(0);
  });
});
