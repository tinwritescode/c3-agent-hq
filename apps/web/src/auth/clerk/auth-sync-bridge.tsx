import { useAuth } from '@clerk/tanstack-react-start';
import { useQueryClient } from '@tanstack/react-query';
import { useRouteContext, useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';

import { isSignInPathname } from '../return-path';

/** Propagates Clerk sign-in/sign-out/account-switch transitions across tabs and clears cached Notes. */
export default function ClerkAuthSyncBridge() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const { authSync } = useRouteContext({ from: '__root__' });
  const router = useRouter();
  const queryClient = useQueryClient();
  const previousRef = useRef<{ isSignedIn: boolean; userId: string | null } | undefined>(undefined);

  useEffect(() => {
    if (!isLoaded) {
      return;
    }
    const current = { isSignedIn, userId: userId ?? null };
    const previous = previousRef.current;
    previousRef.current = current;
    if (previous === undefined) {
      return;
    }
    if (previous.isSignedIn && !current.isSignedIn) {
      authSync.notifySignedOut();
      void (async () => {
        await queryClient.cancelQueries();
        try {
          const { pathname } = router.state.location;
          if (!isSignInPathname(pathname)) {
            await router.navigate({ to: '/sign-in', replace: true });
          }
        } finally {
          queryClient.clear();
        }
      })().catch(() => {});
    } else if (
      (!previous.isSignedIn && current.isSignedIn) ||
      (current.isSignedIn && previous.userId !== current.userId)
    ) {
      queryClient.clear();
      authSync.notifySignedIn();
      void router.invalidate().catch(() => {});
    }
  }, [authSync, isLoaded, isSignedIn, queryClient, router, userId]);

  return null;
}
