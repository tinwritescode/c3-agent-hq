import { describe, expect, test } from 'bun:test';

import { type CryptoKey, exportJWK, exportSPKI, generateKeyPair, SignJWT } from 'jose';
import { z } from 'zod';

import { AUTH_PROVIDER_CLERK } from '../../config/config';
import { createTestConfig, parseJsonResponse, startTestServer } from '../../test/http-test-helper';

import { DEFAULT_ROLE, parseUserId } from './auth.types';
import { ClerkVerifier } from './clerk-verifier';

const principalSchema = z.object({
  user_id: z.string(),
  role: z.string(),
});

async function generateTestRsaMaterial(kid = 'test-clerk-kid-1'): Promise<{
  privateKey: CryptoKey;
  publicPem: string;
  jwksJson: string;
}> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const publicPem = await exportSPKI(publicKey);
  const publicJwk = await exportJWK(publicKey);

  const jwksJson = JSON.stringify({
    keys: [
      { kty: 'EC', use: 'enc', alg: 'ECDH-ES', kid: 'ignored-enc-key' },
      {
        ...publicJwk,
        use: 'sig',
        alg: 'RS256',
        kid,
      },
    ],
  });

  return { privateKey, publicPem, jwksJson };
}

async function signClerkJwt(
  privateKey: CryptoKey,
  kid: string,
  claims: Record<string, unknown>,
): Promise<string> {
  return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid }).sign(privateKey);
}

describe('ClerkVerifier JWKS & static PEM security checks', () => {
  test('verifies RS256 JWKS, org role, caches JWKS, throttles unknown-kid sprays, and supports static PEM', async () => {
    const primary = await generateTestRsaMaterial('test-clerk-kid-1');
    const other = await generateTestRsaMaterial('test-clerk-kid-1');

    let jwksHits = 0;
    const jwksServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const url = new URL(req.url);
        expect(url.pathname).toBe('/jwks');
        expect(req.headers.get('authorization')).toBe('Bearer sk_test_c3_verifier');
        jwksHits += 1;
        return new Response(primary.jwksJson, {
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    try {
      const verifier = await ClerkVerifier.create({
        secretKey: 'sk_test_c3_verifier',
        authorizedParties: ['https://app.tinwritescode.xyz'],
        backendUrl: jwksServer.url.origin,
      });

      const nowSec = Math.floor(Date.now() / 1000);

      // 1. Valid Clerk v2 session JWT with active org role -> "org:admin".
      const orgToken = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2clerkOrgAdmin',
        sid: 'sess_2orgAdmin',
        azp: 'https://app.tinwritescode.xyz',
        v: 2,
        o: { id: 'org_123', slg: 'acme', rol: 'admin' },
        iat: nowSec - 60,
        nbf: nowSec - 60,
        exp: nowSec + 300,
      });
      const p1 = await verifier.verify(orgToken);
      expect(p1.user_id).toBe(parseUserId('user_2clerkOrgAdmin'));
      expect(p1.role).toBe('org:admin');
      expect(jwksHits).toBe(1);

      // 2. Second valid Clerk session JWT (personal account, no org) reuses cached JWKS -> default role.
      const personalToken = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2clerkMember',
        sid: 'sess_2member',
        azp: 'https://app.tinwritescode.xyz',
        iat: nowSec - 60,
        nbf: nowSec - 60,
        exp: nowSec + 300,
      });
      const p2 = await verifier.verify(personalToken);
      expect(p2.user_id).toBe(parseUserId('user_2clerkMember'));
      expect(p2.role).toBe(DEFAULT_ROLE);
      expect(jwksHits).toBe(1);

      // 3. Reject non-session JWT (missing sid) and JWT missing exp.
      const noSidToken = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2customTemplate',
        azp: 'https://app.tinwritescode.xyz',
        iat: nowSec - 60,
        exp: nowSec + 300,
      });
      await expect(verifier.verify(noSidToken)).rejects.toThrow();

      const noExpToken = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2noExp',
        sid: 'sess_2noExp',
        azp: 'https://app.tinwritescode.xyz',
        iat: nowSec - 60,
      });
      await expect(verifier.verify(noExpToken)).rejects.toThrow();

      // 4. Reject expired token.
      const expiredToken = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2expired',
        sid: 'sess_2expired',
        azp: 'https://app.tinwritescode.xyz',
        iat: nowSec - 600,
        exp: nowSec - 60,
      });
      await expect(verifier.verify(expiredToken)).rejects.toThrow();

      // 5. Reject token signed by a different RSA key.
      const tamperedToken = await signClerkJwt(other.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2attacker',
        sid: 'sess_2attacker',
        azp: 'https://app.tinwritescode.xyz',
        iat: nowSec - 60,
        exp: nowSec + 300,
      });
      await expect(verifier.verify(tamperedToken)).rejects.toThrow();

      // 6. Reject token with disallowed or missing azp when AuthorizedParties is configured.
      const badAzpToken = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2wrongOrigin',
        sid: 'sess_2wrongOrigin',
        azp: 'https://evil.example.com',
        iat: nowSec - 60,
        exp: nowSec + 300,
      });
      await expect(verifier.verify(badAzpToken)).rejects.toThrow();

      const missingAzpToken = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2missingAZP',
        sid: 'sess_2missingAZP',
        iat: nowSec - 60,
        exp: nowSec + 300,
      });
      await expect(verifier.verify(missingAzpToken)).rejects.toThrow();

      // 7. Reject non-Clerk & smuggled issuers (path, userinfo, suffix, HTTP, 2-label).
      for (const badIss of [
        'https://evil.example.com',
        'https://evil.example/.clerk.accounts.dev',
        'https://clerk.example.com@evil.example',
        'https://evil.clerk.accounts.dev.attacker.com',
        'http://demo.clerk.accounts.dev',
        'https://clerk.evil',
      ]) {
        const badIssuerToken = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
          iss: badIss,
          sub: 'user_2badIssuer',
          sid: 'sess_2badIssuer',
          azp: 'https://app.tinwritescode.xyz',
          iat: nowSec - 60,
          exp: nowSec + 300,
        });
        await expect(verifier.verify(badIssuerToken)).rejects.toThrow();
      }

      // 8. Unknown kid spray is throttled locally and cannot amplify requests to Clerk /jwks.
      for (let i = 0; i < 6; i++) {
        const sprayToken = await signClerkJwt(primary.privateKey, `unknown-kid-${i}`, {
          iss: 'https://demo.clerk.accounts.dev',
          sub: 'user_2spray',
          sid: 'sess_2spray',
          azp: 'https://app.tinwritescode.xyz',
          iat: nowSec - 60,
          exp: nowSec + 300,
        });
        await expect(verifier.verify(sprayToken)).rejects.toThrow();
      }
      expect(jwksHits).toBeLessThanOrEqual(2);

      // 9. Networkless verification using static CLERK_JWT_KEY:
      //    - single-line escaped \n PEM
      //    - compact raw single-line base64 SPKI (MIIBIjAN... matching clerk-sdk-go/v2 & Clerk Dashboard)
      //    - Clerk v3 session token category (`cat`)
      const escapedPem = primary.publicPem.trim().replaceAll('\n', '\\n');
      const staticVerifier = await ClerkVerifier.create({ jwtKey: escapedPem });
      const p3 = await staticVerifier.verify(personalToken);
      expect(p3.user_id).toBe(parseUserId('user_2clerkMember'));

      const compactBase64Spki = primary.publicPem
        .replace(/-----BEGIN PUBLIC KEY-----/g, '')
        .replace(/-----END PUBLIC KEY-----/g, '')
        .replace(/\s+/g, '');
      const compactKeyVerifier = await ClerkVerifier.create({ jwtKey: compactBase64Spki });
      const pCompact = await compactKeyVerifier.verify(personalToken);
      expect(pCompact.user_id).toBe(parseUserId('user_2clerkMember'));

      const base64EncodedPem = Buffer.from(primary.publicPem, 'utf8').toString('base64');
      const b64PemVerifier = await ClerkVerifier.create({ jwtKey: base64EncodedPem });
      const pB64Pem = await b64PemVerifier.verify(personalToken);
      expect(pB64Pem.user_id).toBe(parseUserId('user_2clerkMember'));

      const clerkV3SessionToken = await new SignJWT({
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2clerkV3',
        sid: 'sess_2clerkV3',
        iat: nowSec - 60,
        nbf: nowSec - 60,
        exp: nowSec + 300,
      })
        .setProtectedHeader({
          alg: 'RS256',
          typ: 'JWT',
          kid: 'test-clerk-kid-1',
          cat: 'cl_B7d4PD111AAA',
        })
        .sign(primary.privateKey);
      const p4 = await staticVerifier.verify(clerkV3SessionToken);
      expect(p4.user_id).toBe(parseUserId('user_2clerkV3'));

      // Reject Clerk non-session JWT template category (cl_B7d4PD222AAA).
      const templateToken = await new SignJWT({
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2template',
        sid: 'sess_2template',
        iat: nowSec - 60,
        exp: nowSec + 300,
      })
        .setProtectedHeader({
          alg: 'RS256',
          typ: 'JWT',
          kid: 'test-clerk-kid-1',
          cat: 'cl_B7d4PD222AAA',
        })
        .sign(primary.privateKey);
      await expect(staticVerifier.verify(templateToken)).rejects.toThrow();

      // 10. Reject empty config, invalid PEM key, or blank-only AuthorizedParties at startup.
      await expect(ClerkVerifier.create({})).rejects.toThrow();
      await expect(ClerkVerifier.create({ jwtKey: 'not-a-valid-pem' })).rejects.toThrow();
      await expect(
        ClerkVerifier.create({ jwtKey: primary.publicPem, authorizedParties: [' ', ''] }),
      ).rejects.toThrow();
    } finally {
      await jwksServer.stop(true);
    }
  });

  test('Clerk Bearer auth HTTP flow hides /api/v1/auth/token and verifies /api/v1/auth/me', async () => {
    const primary = await generateTestRsaMaterial('test-clerk-kid-1');
    const verifier = await ClerkVerifier.create({ jwtKey: primary.publicPem });

    const cfg = createTestConfig({
      authProvider: AUTH_PROVIDER_CLERK,
      clerkJwtKey: primary.publicPem,
    });

    const srv = await startTestServer({ cfg, verifier });
    try {
      // Local token route must NOT be mounted when AUTH_PROVIDER=clerk.
      const tokenRouteRes = await fetch(`${srv.baseUrl}/api/v1/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'demo', password: 'demo1234' }),
      });
      expect(tokenRouteRes.status).toBe(404);

      const nowSec = Math.floor(Date.now() / 1000);
      const token = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2httpFlow',
        sid: 'sess_2httpFlow',
        iat: nowSec - 60,
        exp: nowSec + 300,
      });

      const meRes = await fetch(`${srv.baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(meRes.status).toBe(200);
      const principal = await parseJsonResponse(meRes, principalSchema);
      expect(principal.user_id).toBe('user_2httpFlow');
      expect(principal.role).toBe(DEFAULT_ROLE);
    } finally {
      await srv.close();
    }
  });

  test('coalesces 10 concurrent cold-start JWKS fetches into a single /jwks request', async () => {
    const primary = await generateTestRsaMaterial('test-clerk-kid-1');

    let jwksHits = 0;
    const jwksServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch() {
        jwksHits += 1;
        await Bun.sleep(30);
        return new Response(primary.jwksJson, {
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    try {
      const verifier = await ClerkVerifier.create({
        secretKey: 'sk_test_c3_cold_start_coalesce',
        backendUrl: jwksServer.url.origin,
      });

      const nowSec = Math.floor(Date.now() / 1000);
      const token = await signClerkJwt(primary.privateKey, 'test-clerk-kid-1', {
        iss: 'https://demo.clerk.accounts.dev',
        sub: 'user_2concurrent',
        sid: 'sess_2concurrent',
        iat: nowSec - 60,
        exp: nowSec + 300,
      });

      const results = await Promise.all(Array.from({ length: 10 }, () => verifier.verify(token)));

      for (const p of results) {
        expect(p.user_id).toBe(parseUserId('user_2concurrent'));
      }
      expect(jwksHits).toBe(1);
    } finally {
      await jwksServer.stop(true);
    }
  });
});
