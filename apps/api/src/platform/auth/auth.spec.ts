import { describe, expect, test } from 'bun:test';

import { SignJWT } from 'jose';
import { z } from 'zod';

import { createTestConfig, parseJsonResponse, startTestServer } from '../../test/http-test-helper';

import { BEARER_SCHEME_NAME, parseUserId } from './auth.types';
import { LocalTokenManager } from './local-token-manager';

const openApiAuthSpecSchema = z.object({
  openapi: z.string(),
  components: z.object({
    securitySchemes: z.record(z.string(), z.record(z.string(), z.string())),
  }),
  paths: z.record(
    z.string(),
    z.record(z.string(), z.object({ security: z.array(z.unknown()).optional() })),
  ),
});

const tokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.string(),
  expires_in: z.number(),
});

const principalSchema = z.object({
  user_id: z.string(),
  role: z.string(),
});

describe('local JWT auth', () => {
  test('LocalTokenManager issues, parses, and enforces signature / exp / issuer', async () => {
    const secret = 'test-secret-32-bytes-minimum-key';
    const tokenManager = new LocalTokenManager({
      secret,
      issuer: 'c3-test',
      ttlMs: 10 * 60 * 1000,
    });

    const { accessToken, expiresIn } = await tokenManager.issue({
      userId: 'alice',
      role: 'admin',
    });
    expect(expiresIn).toBe(600);

    const claims = await tokenManager.parse(accessToken);
    expect(claims.sub).toBe(parseUserId('alice'));
    expect(claims.role).toBe('admin');
    expect(claims.iss).toBe('c3-test');

    // Reject token signed with a different secret.
    const other = new LocalTokenManager({
      secret: 'different-secret-32-bytes-key!!',
      issuer: 'c3-test',
      ttlMs: 10 * 60 * 1000,
    });
    await expect(other.parse(accessToken)).rejects.toThrow();

    // Reject expired token.
    const secretBytes = new TextEncoder().encode(secret);
    const expiredRaw = await new SignJWT({ role: 'member' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('c3-test')
      .setSubject('alice')
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(secretBytes);
    await expect(tokenManager.parse(expiredRaw)).rejects.toThrow();

    // Reject token missing the exp claim.
    const noExpRaw = await new SignJWT({ role: 'member' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('c3-test')
      .setSubject('alice')
      .sign(secretBytes);
    await expect(tokenManager.parse(noExpRaw)).rejects.toThrow();
  });

  test('Bearer auth HTTP flow and OpenAPI 3.1 bearerAuth security scheme', async () => {
    const cfg = createTestConfig({
      jwtSecret: 'test-jwt-secret-key-at-least-32-bytes!',
      jwtIssuer: 'c3-test',
      jwtTtlMs: 15 * 60 * 1000,
      authDemoEnabled: true,
      authDemoUsername: 'demo',
      authDemoPassword: 'demo1234',
    });

    const srv = await startTestServer({ cfg });
    try {
      // 1. OpenAPI 3.1 exposes bearerAuth security scheme and attaches it to /api/v1/auth/me.
      const specRes = await fetch(`${srv.baseUrl}/openapi.json`);
      expect(specRes.status).toBe(200);
      const spec = await parseJsonResponse(specRes, openApiAuthSpecSchema);
      expect(spec.openapi).toBe('3.1.0');
      const bearer = spec.components.securitySchemes[BEARER_SCHEME_NAME];
      expect(bearer?.['type']).toBe('http');
      expect(bearer?.['scheme']).toBe('bearer');
      expect(bearer?.['bearerFormat']).toBe('JWT');
      expect(spec.paths['/api/v1/auth/me']?.['get']?.security?.length).toBeGreaterThan(0);

      // 2. Unauthenticated call to /api/v1/auth/me -> 401 RFC 9457 Problem Details + WWW-Authenticate.
      const unauthRes = await fetch(`${srv.baseUrl}/api/v1/auth/me`);
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get('www-authenticate')).toContain('Bearer');
      expect(unauthRes.headers.get('content-type')).toContain('application/problem+json');

      // 3. Wrong credentials -> 401.
      const badLoginRes = await fetch(`${srv.baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'demo', password: 'wrong' }),
      });
      expect(badLoginRes.status).toBe(401);
      expect(badLoginRes.headers.get('content-type')).toContain('application/problem+json');

      // 4. Valid credentials -> 200 with Bearer JWT + Cache-Control: no-store.
      const loginRes = await fetch(`${srv.baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
      });
      expect(loginRes.status).toBe(200);
      expect(loginRes.headers.get('cache-control')).toBe('no-store');
      expect(loginRes.headers.get('pragma')).toBe('no-cache');

      const tokenBody = await parseJsonResponse(loginRes, tokenResponseSchema);
      expect(tokenBody.token_type).toBe('Bearer');
      expect(tokenBody.access_token.length).toBeGreaterThan(0);
      expect(tokenBody.expires_in).toBe(900);

      // 5. Authenticated call with Bearer token -> 200 with decoded Principal.
      const meRes = await fetch(`${srv.baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${tokenBody.access_token}` },
      });
      expect(meRes.status).toBe(200);
      const principal = await parseJsonResponse(meRes, principalSchema);
      expect(principal.user_id).toBe('demo');
      expect(principal.role).toBe('member');
    } finally {
      await srv.close();
    }
  });
});
