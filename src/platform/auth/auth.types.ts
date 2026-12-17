/**
 * OpenAPI 3.1 security scheme key registered in components.securitySchemes
 * and referenced by protected operations (DRY).
 */
export const BEARER_SCHEME_NAME = 'bearerAuth';

/**
 * Assigned when a verified token carries no explicit role claim.
 */
export const DEFAULT_ROLE = 'member';

export const WWW_AUTHENTICATE_HEADER = 'Bearer realm="c3-api"';
export const UNAUTHORIZED_DETAIL = 'missing or invalid bearer token';

/**
 * Branded authenticated subject identifier validated at the auth boundary.
 * Constructed strictly via the verifying type guard `isUserId` (never via `as`).
 */
export type UserId = string & { readonly __brand: 'UserId' };

export function isUserId(value: string): value is UserId {
  return value.length > 0 && value.trim() === value;
}

export function parseUserId(raw: string): UserId {
  const trimmed = raw.trim();
  if (!isUserId(trimmed)) {
    throw new Error('user id must not be empty');
  }
  return trimmed;
}

/**
 * Authenticated caller extracted from a verified Bearer JWT.
 * Domain services receive user_id/role directly without importing HTTP, JWT, or Clerk SDKs.
 */
export interface Principal {
  readonly user_id: UserId;
  readonly role: string;
}

/**
 * Narrow authentication seam implemented by both ClerkVerifier (production)
 * and LocalTokenManager (local dev / tests).
 */
export interface AuthVerifier {
  verify(rawToken: string): Promise<Principal>;
}

export interface DemoCredentials {
  readonly username: string;
  readonly password: string;
}

export const AUTH_VERIFIER_TOKEN = Symbol('AUTH_VERIFIER');
export const LOCAL_TOKEN_MANAGER_TOKEN = Symbol('LOCAL_TOKEN_MANAGER');
export const DEMO_CREDENTIALS_TOKEN = Symbol('DEMO_CREDENTIALS');
