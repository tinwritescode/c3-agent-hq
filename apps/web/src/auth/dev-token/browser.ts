import { DEV_TOKEN_COOKIE, devTokenExpiresAt } from '@c3/web-util/dev-token';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';

import { clearDevToken, defaultDevOwnerId, issueDevToken } from './request.server';

const signInInputSchema = z.object({ ownerId: z.string().trim().min(1).optional() }).optional();

/** Signs the browser in with a local HS256 dev token. Protected by Start's CSRF middleware. */
export const signInWithDevToken = createServerFn({ method: 'POST' })
  .validator((input: unknown) => signInInputSchema.parse(input))
  .handler(({ data }) => issueDevToken(data?.ownerId));

/** Signs the browser out by clearing the dev token cookie. Protected by Start's CSRF middleware. */
export const signOutWithDevToken = createServerFn({ method: 'POST' }).handler(() => {
  clearDevToken();
});

/** Reads `DEV_OWNER_ID` from the server so the local sign-in form pre-fills it. */
export const fetchDefaultDevOwnerId = createServerFn({ method: 'GET' }).handler(() =>
  defaultDevOwnerId(),
);

/** The unexpired token from the browser cookie, or `undefined` when signed out or expired. */
export function devTokenInBrowser(): string | undefined {
  const current = readCookie(DEV_TOKEN_COOKIE);
  if (current !== undefined && devTokenExpiresAt(current) > Date.now()) {
    return current;
  }
  return undefined;
}

/** Expires the dev token cookie in the browser immediately (e.g. after a 401 from the API). */
export function clearDevTokenCookie(): void {
  if (typeof document === 'undefined') {
    return;
  }
  document.cookie = `${DEV_TOKEN_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
}

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') {
    return undefined;
  }
  const prefix = `${name}=`;
  return document.cookie
    .split('; ')
    .find((cookie) => cookie.startsWith(prefix))
    ?.slice(prefix.length);
}
