import { randomUUID } from 'node:crypto';
import { type JWTPayload, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import {
  type AuthVerifier,
  DEFAULT_ROLE,
  type Principal,
  parseUserId,
  type UserId,
} from './auth.types';

export interface LocalTokenClaims extends JWTPayload {
  readonly role: string;
  readonly sub: UserId;
  readonly iss: string;
  readonly exp: number;
}

export interface IssueTokenParams {
  readonly userId: string;
  readonly role?: string;
}

export interface IssuedToken {
  readonly accessToken: string;
  readonly expiresIn: number;
}

const localPayloadSchema = z
  .object({
    sub: z.string().trim().min(1),
    exp: z.number(),
    iss: z.string().optional(),
    role: z.string().optional(),
  })
  .loose();

/**
 * Issues and verifies HS256 JWT bearer tokens using `jose` (RFC 7519).
 * Used when AUTH_PROVIDER=local for zero-setup local development and tests.
 */
export class LocalTokenManager implements AuthVerifier {
  private readonly secret: Uint8Array;
  private readonly issuer: string;
  private readonly ttlMs: number;
  private readonly now: () => Date;

  constructor(options: {
    secret: string;
    issuer: string;
    ttlMs: number;
    now?: () => Date;
  }) {
    if (!options.secret) {
      throw new Error('jwt secret must not be empty');
    }
    if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) {
      throw new Error('jwt ttl must be positive');
    }
    this.secret = new TextEncoder().encode(options.secret);
    this.issuer = options.issuer || 'c3-api';
    this.ttlMs = options.ttlMs;
    this.now = options.now ?? (() => new Date());
  }

  async issue(params: IssueTokenParams): Promise<IssuedToken> {
    const userId = parseUserId(params.userId);
    const effectiveRole = params.role && params.role.trim() !== '' ? params.role : DEFAULT_ROLE;
    const nowSec = Math.floor(this.now().getTime() / 1000);
    const expiresIn = Math.floor(this.ttlMs / 1000);

    const accessToken = await new SignJWT({ role: effectiveRole })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setJti(randomUUID())
      .setIssuer(this.issuer)
      .setSubject(userId)
      .setIssuedAt(nowSec)
      .setNotBefore(nowSec)
      .setExpirationTime(nowSec + expiresIn)
      .sign(this.secret);

    return { accessToken, expiresIn };
  }

  async parse(rawToken: string): Promise<LocalTokenClaims> {
    const { payload } = await jwtVerify(rawToken, this.secret, {
      algorithms: ['HS256'],
      issuer: this.issuer,
      currentDate: this.now(),
      requiredClaims: ['exp', 'sub'],
    });

    const parsed = localPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error('invalid jwt claims');
    }

    const role = parsed.data.role && parsed.data.role !== '' ? parsed.data.role : DEFAULT_ROLE;

    return {
      ...payload,
      role,
      sub: parseUserId(parsed.data.sub),
      iss: parsed.data.iss ?? this.issuer,
      exp: parsed.data.exp,
    };
  }

  async verify(rawToken: string): Promise<Principal> {
    const claims = await this.parse(rawToken);
    return {
      user_id: claims.sub,
      role: claims.role || DEFAULT_ROLE,
    };
  }
}
