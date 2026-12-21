import { type CryptoKey, decodeProtectedHeader, importJWK, importSPKI, jwtVerify } from 'jose';
import { z } from 'zod';

import { type AuthVerifier, DEFAULT_ROLE, type Principal, parseUserId } from './auth.types';

const DEFAULT_CLERK_BACKEND_URL = 'https://api.clerk.com/v1';
const DEFAULT_JWKS_HTTP_TIMEOUT_MS = 10_000;
const DEFAULT_JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const DEFAULT_JWKS_REFRESH_INTERVAL_MS = 10_000;
const DEFAULT_JWKS_REFRESH_BURST = 2;
const MAX_JWKS_RESPONSE_BYTES = 1 << 20; // 1 MiB safety cap

// Clerk JWT category identifiers from @clerk/backend.
const CLERK_SESSION_TOKEN_CATEGORY = 'cl_B7d4PD111AAA';
const DISALLOWED_TOKEN_TYPES = new Set(['at+jwt', 'application/at+jwt']);

const jwkEntrySchema = z.object({
  kty: z.string(),
  kid: z.string().exactOptional(),
  alg: z.string().exactOptional(),
  use: z.string().exactOptional(),
  n: z.string().exactOptional(),
  e: z.string().exactOptional(),
  crv: z.string().exactOptional(),
  x: z.string().exactOptional(),
  y: z.string().exactOptional(),
});

const jwksResponseSchema = z.object({
  keys: z.array(jwkEntrySchema),
});

const clerkProtectedHeaderSchema = z
  .object({
    alg: z.string().optional(),
    typ: z.string().optional(),
    kid: z.string().optional(),
    cat: z.string().optional(),
  })
  .loose();

const clerkJwtPayloadSchema = z
  .object({
    sub: z.string().trim().min(1),
    sid: z.string().trim().min(1),
    iss: z.string().trim().min(1),
    exp: z.number(),
    azp: z.string().optional(),
    o: z
      .object({
        rol: z.string().optional(),
      })
      .loose()
      .optional(),
    org_role: z.string().optional(),
  })
  .loose();

type ClerkJwtPayload = z.infer<typeof clerkJwtPayloadSchema>;

/**
 * Normalizes `CLERK_JWT_KEY` into a standard SPKI PEM block.
 * Accepts all three formats supported by Go C3 / `clerk-sdk-go/v2`:
 *   1. Multiline SPKI PEM (`-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----`)
 *   2. Single-line `\n`-escaped PEM (Railway/Docker env var format)
 *   3. Compact single-line raw base64 SPKI public key (`MIIBIjANBgkq...`) or base64-encoded PEM
 */
export function normalizeClerkPublicKeyPem(rawKey: string): string {
  const unescaped = rawKey.replaceAll('\\n', '\n').trim();
  if (unescaped.includes('-----BEGIN ')) {
    return unescaped;
  }

  const compact = unescaped.replace(/\s+/g, '');
  if (compact === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    throw new Error('key must be a valid PEM or compact base64 SPKI public key');
  }

  const decodedUtf8 = Buffer.from(compact, 'base64').toString('utf8').trim();
  if (decodedUtf8.startsWith('-----BEGIN ')) {
    return decodedUtf8;
  }

  const lines = compact.match(/.{1,64}/g) ?? [compact];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----`;
}

export interface ClerkVerifierConfig {
  readonly secretKey?: string;
  readonly jwtKey?: string;
  readonly authorizedParties?: readonly string[];
  readonly proxyUrl?: string;
  /** Optional override for tests or custom Clerk Backend API endpoints (appends `/jwks`). */
  readonly backendUrl?: string;
  /** Optional custom fetch implementation (useful for unit tests). */
  readonly fetchFn?: typeof fetch;
  /** Optional JWKS refresh timeout override. */
  readonly timeoutMs?: number;
}

class RefreshRateLimiter {
  private tokens: number;
  private lastRefillMs: number;

  constructor(
    private readonly intervalMs: number,
    private readonly burst: number,
  ) {
    this.tokens = burst;
    this.lastRefillMs = Date.now();
  }

  allow(): boolean {
    const now = Date.now();
    const elapsed = now - this.lastRefillMs;
    if (elapsed > 0) {
      const refill = elapsed / this.intervalMs;
      this.tokens = Math.min(this.burst, this.tokens + refill);
      this.lastRefillMs = now;
    }
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }
}

/**
 * Validates Clerk session JWTs using either:
 *   - Static public key (`CLERK_JWT_KEY` in PEM, escaped PEM, or compact base64 SPKI format,
 *     parsed once at startup for zero per-request parsing overhead and zero network dependency), or
 *   - Singleflight-coalesced, rate-limited, 1-hour-cached JWKS fetcher (`CLERK_SECRET_KEY`).
 *
 * Security checks enforced on every token:
 *   - RS256 signature verification and required `sub`, `sid`, `exp`, `iss` session claims
 *   - Rejects non-session Clerk token categories (`cat`) and OAuth access tokens (`at+jwt`)
 *   - Valid Clerk issuer (`https://clerk.*`, `*.clerk.accounts*`, or `CLERK_PROXY_URL`)
 *   - Optional `CLERK_AUTHORIZED_PARTIES` (`azp` allowlist; missing `azp` rejected)
 *   - Active organization role extraction (Clerk v2 `o.rol` -> `org:<rol>` or v1 `org_role`, default `"member"`)
 *   - Singleflight cold-start coalescing + unknown-`kid` refresh throttling + 1 MiB response cap
 */
export class ClerkVerifier implements AuthVerifier {
  private readonly secretKey: string;
  private readonly staticKey: CryptoKey | null;
  private readonly authorizedParties: Set<string> | null;
  private readonly proxyUrl: string;
  private readonly jwksUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly refreshLimiter: RefreshRateLimiter;

  private cachedKeys = new Map<string, CryptoKey>();
  private cacheExpiresAtMs = 0;
  private inFlightFetch: Promise<Map<string, CryptoKey>> | null = null;

  private constructor(params: {
    secretKey: string;
    staticKey: CryptoKey | null;
    authorizedParties: Set<string> | null;
    proxyUrl: string;
    jwksUrl: string;
    fetchFn: typeof fetch;
    timeoutMs: number;
  }) {
    this.secretKey = params.secretKey;
    this.staticKey = params.staticKey;
    this.authorizedParties = params.authorizedParties;
    this.proxyUrl = params.proxyUrl;
    this.jwksUrl = params.jwksUrl;
    this.fetchFn = params.fetchFn;
    this.timeoutMs = params.timeoutMs;
    this.refreshLimiter = new RefreshRateLimiter(
      DEFAULT_JWKS_REFRESH_INTERVAL_MS,
      DEFAULT_JWKS_REFRESH_BURST,
    );
  }

  /**
   * Constructs and eagerly validates a ClerkVerifier at startup (including parsing
   * `CLERK_JWT_KEY` once so invalid keys fail fast before serving traffic).
   */
  static async create(cfg: ClerkVerifierConfig): Promise<ClerkVerifier> {
    const secretKey = (cfg.secretKey ?? '').trim();
    const rawJwtKey = (cfg.jwtKey ?? '').trim();

    if (secretKey === '' && rawJwtKey === '') {
      throw new Error('clerk auth requires CLERK_SECRET_KEY or CLERK_JWT_KEY');
    }

    let staticKey: CryptoKey | null = null;
    if (rawJwtKey !== '') {
      try {
        const pem = normalizeClerkPublicKeyPem(rawJwtKey);
        staticKey = await importSPKI(pem, 'RS256');
      } catch (err) {
        throw new Error(
          `invalid CLERK_JWT_KEY: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
    }

    let authorizedParties: Set<string> | null = null;
    if (cfg.authorizedParties && cfg.authorizedParties.length > 0) {
      const cleaned = cfg.authorizedParties
        .map((origin) => origin.trim())
        .filter((origin) => origin !== '');
      if (cleaned.length === 0) {
        throw new Error(
          'CLERK_AUTHORIZED_PARTIES must contain at least one non-empty origin when set',
        );
      }
      authorizedParties = new Set(cleaned);
    }

    const proxyUrl = (cfg.proxyUrl ?? '').trim();
    const baseUrl = (cfg.backendUrl ?? DEFAULT_CLERK_BACKEND_URL).trim().replace(/\/+$/, '');
    const jwksUrl = `${baseUrl}/jwks`;

    return new ClerkVerifier({
      secretKey,
      staticKey,
      authorizedParties,
      proxyUrl,
      jwksUrl,
      fetchFn: cfg.fetchFn ?? fetch,
      timeoutMs: cfg.timeoutMs ?? DEFAULT_JWKS_HTTP_TIMEOUT_MS,
    });
  }

  async verify(rawToken: string): Promise<Principal> {
    if (rawToken.trim() === '') {
      throw new Error('empty bearer token');
    }

    const header = clerkProtectedHeaderSchema.parse(decodeProtectedHeader(rawToken));
    if (header.alg !== 'RS256') {
      throw new Error('unsupported clerk jwt algorithm');
    }
    if (header.typ !== undefined && DISALLOWED_TOKEN_TYPES.has(header.typ.toLowerCase())) {
      throw new Error('oauth access tokens are not valid clerk session tokens');
    }
    if (header.cat !== undefined && header.cat !== CLERK_SESSION_TOKEN_CATEGORY) {
      throw new Error('non-session clerk token category');
    }

    let verificationKey: CryptoKey;
    if (this.staticKey !== null) {
      verificationKey = this.staticKey;
    } else {
      const kid = header.kid ?? '';
      if (kid === '') {
        throw new Error('clerk jwt missing kid header');
      }
      verificationKey = await this.resolveSigningKey(kid);
    }

    const { payload } = await jwtVerify(rawToken, verificationKey, {
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'exp', 'iss'],
      clockTolerance: 5,
    });

    const parsedPayload = clerkJwtPayloadSchema.safeParse(payload);
    if (!parsedPayload.success) {
      throw new Error('invalid clerk bearer token');
    }

    return this.extractValidatedPrincipal(parsedPayload.data);
  }

  private async resolveSigningKey(kid: string): Promise<CryptoKey> {
    const now = Date.now();
    if (now < this.cacheExpiresAtMs) {
      const cached = this.cachedKeys.get(kid);
      if (cached) {
        return cached;
      }
    }

    // Either cache expired/cold or unknown kid (key rotation) -> coalesced & rate-limited refresh.
    const refreshed = await this.fetchJwksCoalesced();
    const key = refreshed.get(kid);
    if (!key) {
      throw new Error(`clerk jwk not found for kid "${kid}"`);
    }
    return key;
  }

  private async fetchJwksCoalesced(): Promise<Map<string, CryptoKey>> {
    if (this.inFlightFetch !== null) {
      return this.inFlightFetch;
    }

    if (!this.refreshLimiter.allow()) {
      throw new Error('jwks refresh rate limit exceeded');
    }

    const fetchPromise = this.executeJwksFetch().finally(() => {
      if (this.inFlightFetch === fetchPromise) {
        this.inFlightFetch = null;
      }
    });
    this.inFlightFetch = fetchPromise;
    return fetchPromise;
  }

  private async executeJwksFetch(): Promise<Map<string, CryptoKey>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();

    try {
      const response = await this.fetchFn(this.jwksUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`clerk jwks request failed with status ${response.status}`);
      }

      const rawBytes = await readResponseBytesWithCap(response, MAX_JWKS_RESPONSE_BYTES);
      const parsedJson: unknown = JSON.parse(new TextDecoder().decode(rawBytes));
      const parsed = jwksResponseSchema.parse(parsedJson);

      const nextKeys = new Map<string, CryptoKey>();
      for (const jwkEntry of parsed.keys) {
        if (!jwkEntry.kid || jwkEntry.kty !== 'RSA') {
          continue;
        }
        if (jwkEntry.use && jwkEntry.use !== 'sig') {
          continue;
        }
        if (jwkEntry.alg && jwkEntry.alg !== 'RS256') {
          continue;
        }
        try {
          const imported = await importJWK(jwkEntry, 'RS256');
          if (!(imported instanceof Uint8Array)) {
            nextKeys.set(jwkEntry.kid, imported);
          }
        } catch {
          // Ignore individual malformed/incompatible JWKs so one bad key never breaks JWKS refresh.
        }
      }

      if (nextKeys.size === 0) {
        throw new Error('clerk jwks response contained no usable RS256 signing keys');
      }

      this.cachedKeys = nextKeys;
      this.cacheExpiresAtMs = Date.now() + DEFAULT_JWKS_CACHE_TTL_MS;
      return nextKeys;
    } finally {
      clearTimeout(timer);
    }
  }

  private extractValidatedPrincipal(claims: ClerkJwtPayload): Principal {
    if (!isValidClerkIssuer(claims.iss, this.proxyUrl)) {
      throw new Error('invalid clerk token issuer');
    }

    if (this.authorizedParties !== null) {
      const azp = claims.azp ?? '';
      if (azp === '' || !this.authorizedParties.has(azp)) {
        throw new Error('unauthorized clerk token party (azp)');
      }
    }

    return {
      user_id: parseUserId(claims.sub),
      role: extractClerkRole(claims),
    };
  }
}

const CLERK_MANAGED_ISSUER_SUFFIXES = [
  '.clerk.accounts.dev',
  '.clerk.accountsstage.dev',
  '.clerk.accounts.lclclerk.com',
] as const;

export function isValidClerkIssuer(iss: string, proxyUrl?: string): boolean {
  if (proxyUrl && proxyUrl !== '') {
    return iss === proxyUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(iss);
  } catch {
    return false;
  }

  // Must be a clean HTTPS origin with no credentials, query, fragment, or extra path segments.
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    (parsed.pathname !== '/' && parsed.pathname !== '')
  ) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    CLERK_MANAGED_ISSUER_SUFFIXES.some(
      (suffix) => host.endsWith(suffix) && host.length > suffix.length,
    )
  ) {
    return true;
  }

  // Production Clerk custom domains follow `https://clerk.<domain>.<tld>` (at least 3 labels).
  const labels = host.split('.');
  return labels.length >= 3 && labels[0] === 'clerk' && labels.every((label) => label.length > 0);
}

function extractClerkRole(claims: ClerkJwtPayload): string {
  // Clerk Session JWT v2 compact org claim: { o: { id, slg, rol: "admin" } } -> "org:admin"
  const rawRole = claims.o?.rol;
  if (rawRole !== undefined && rawRole.trim() !== '') {
    const trimmed = rawRole.trim();
    return trimmed.startsWith('org:') ? trimmed : `org:${trimmed}`;
  }

  // Clerk Session JWT v1 claim: org_role
  const orgV1Role = claims.org_role;
  if (orgV1Role !== undefined && orgV1Role.trim() !== '') {
    return orgV1Role.trim();
  }

  return DEFAULT_ROLE;
}

async function readResponseBytesWithCap(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    return new Uint8Array(0);
  }
  const body: ReadableStream<Uint8Array> = response.body;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('jwks response exceeds maximum size');
    }
    chunks.push(value);
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}
