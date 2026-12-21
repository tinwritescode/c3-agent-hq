import { localizeHref } from '@c3/web-i18n';
import type { QueryClient } from '@tanstack/react-query';
import { type AnyRouter, redirect } from '@tanstack/react-router';

import type { RouterContext } from '../app-router';

import type { AuthTabSync } from './auth-tab-sync-types';
import { isSignInPathname, safeReturnPath } from './return-path';
import type { AuthSession } from './session-types';

interface GuardArgs {
  readonly context: RouterContext & { readonly signedIn?: boolean };
  readonly location: { readonly href: string };
}

/** Runs in a protected route's `beforeLoad`. Sends signed-out visitors to `/sign-in` with a return path. */
export async function requireSignedIn({ context, location }: GuardArgs): Promise<void> {
  const signedIn = context.signedIn ?? (await context.auth.isSignedIn());
  if (signedIn) {
    return;
  }
  throw redirect({
    to: '/sign-in',
    search: { redirect: safeReturnPath(location.href) },
  });
}

interface GuestArgs {
  readonly context: RouterContext & { readonly signedIn?: boolean };
  readonly redirectTo?: string | undefined;
}

/** Runs in `/sign-in`'s `beforeLoad`. Sends already-signed-in Owners straight to their destination. */
export async function redirectIfSignedIn({ context, redirectTo }: GuestArgs): Promise<void> {
  const signedIn = context.signedIn ?? (await context.auth.isSignedIn());
  if (!signedIn) {
    return;
  }
  throw redirect({ href: localizeHref(safeReturnPath(redirectTo)) });
}

interface UnauthorizedArgs {
  readonly router: AnyRouter;
  readonly queryClient: QueryClient;
  readonly auth: AuthSession;
  readonly authSync?: AuthTabSync;
}

/** Clears cached private data, notifies other tabs, and sends the Owner to `/sign-in` after a 401. */
export function handleUnauthorizedSession({
  router,
  queryClient,
  auth,
  authSync,
}: UnauthorizedArgs): void {
  const { pathname, href } = router.state.location;
  if (isSignInPathname(pathname)) {
    return;
  }
  auth.clearLocalSession();
  authSync?.notifySignedOut();
  queryClient.clear();
  void router.navigate({
    to: '/sign-in',
    search: { redirect: safeReturnPath(href) },
    replace: true,
  });
}
