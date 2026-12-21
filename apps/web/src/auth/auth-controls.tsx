import { m } from '@c3/web-i18n';
import { Button } from '@c3/web-ui/button';
import { SignOutIcon } from '@c3/web-ui/icon';
import { useQueryClient } from '@tanstack/react-query';
import { useRouteContext, useRouter } from '@tanstack/react-router';
import { useState } from 'react';

/** Header account control: Clerk's `<UserButton />` in Clerk mode, or a Sign out button in dev mode. */
export function AuthControls() {
  const { auth, authSync, signedIn } = useRouteContext({ from: '__root__' });
  const router = useRouter();
  const queryClient = useQueryClient();
  const [isSigningOut, setIsSigningOut] = useState(false);

  if (auth.getMode() === 'clerk') {
    const ClerkUserControl = auth.ClerkUserControl;
    return ClerkUserControl === undefined ? null : <ClerkUserControl />;
  }

  if (!signedIn) {
    return null;
  }

  async function handleSignOut() {
    setIsSigningOut(true);
    try {
      await auth.signOut();
      authSync.notifySignedOut();
      await queryClient.cancelQueries();
      try {
        await router.navigate({ to: '/sign-in', replace: true });
      } finally {
        queryClient.clear();
      }
    } finally {
      setIsSigningOut(false);
    }
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="max-md:w-8 max-md:px-0"
      disabled={isSigningOut}
      onClick={() => {
        void handleSignOut();
      }}
    >
      <SignOutIcon className="md:hidden" />
      <span className="max-md:sr-only">
        {isSigningOut ? m.auth_controls_signing_out() : m.auth_controls_sign_out()}
      </span>
    </Button>
  );
}
