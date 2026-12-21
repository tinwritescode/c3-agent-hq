import { DEV_TOKEN_COOKIE, signDevToken, verifyDevToken } from '@c3/web-util/dev-token';
import { deleteCookie, getCookie, setCookie } from '@tanstack/react-start/server';

import { serverEnv } from '../../env/env.server';

const TTL_SECONDS = 60 * 60;

function requireDevTokenEnv() {
  const env = serverEnv();
  if (env.AUTH_MODE !== 'dev-token') {
    throw new Error('dev-token auth is disabled when AUTH_MODE is not dev-token');
  }
  return env;
}

/** The verified dev token the browser sent, or `undefined` when missing, expired or invalid. */
export async function devTokenForRequest(): Promise<string | undefined> {
  const { JWT_SECRET, JWT_ISSUER } = requireDevTokenEnv();
  const current = getCookie(DEV_TOKEN_COOKIE);
  if (current === undefined) {
    return undefined;
  }
  const ownerId = await verifyDevToken({
    token: current,
    secret: JWT_SECRET,
    issuer: JWT_ISSUER,
  });
  return ownerId === undefined ? undefined : current;
}

/** Signs a local HS256 JWT for the given Owner (defaulting to `DEV_OWNER_ID`) and sets its cookie. */
export async function issueDevToken(ownerId?: string): Promise<string> {
  const { JWT_SECRET, JWT_ISSUER, DEV_OWNER_ID } = requireDevTokenEnv();
  const subject = ownerId !== undefined && ownerId.trim() !== '' ? ownerId.trim() : DEV_OWNER_ID;
  const token = await signDevToken({
    secret: JWT_SECRET,
    issuer: JWT_ISSUER,
    ownerId: subject,
    ttlSeconds: TTL_SECONDS,
  });
  setCookie(DEV_TOKEN_COOKIE, token, { path: '/', sameSite: 'lax', maxAge: TTL_SECONDS });
  return token;
}

/** Clears the dev token cookie on sign-out. */
export function clearDevToken(): void {
  requireDevTokenEnv();
  deleteCookie(DEV_TOKEN_COOKIE, { path: '/', sameSite: 'lax' });
}

/** The default Owner ID shown on the local dev sign-in form. */
export function defaultDevOwnerId(): string {
  return requireDevTokenEnv().DEV_OWNER_ID;
}
