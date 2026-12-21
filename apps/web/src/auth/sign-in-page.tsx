import { localizeHref, m } from '@c3/web-i18n';
import { Button } from '@c3/web-ui/button';
import { useQueryClient } from '@tanstack/react-query';
import { useRouteContext, useRouter } from '@tanstack/react-router';
import { type SyntheticEvent, useId, useState } from 'react';

import { safeReturnPath } from './return-path';

interface SignInPageProps {
  readonly redirectTo?: string | undefined;
  readonly defaultDevOwnerId?: string | undefined;
}

/** Renders Clerk's `<SignIn />` in Clerk mode, or the local dev-token sign-in form in dev mode. */
export function SignInPage({ redirectTo, defaultDevOwnerId = 'dev-owner' }: SignInPageProps) {
  const { auth, authSync } = useRouteContext({ from: '__root__' });
  const router = useRouter();
  const queryClient = useQueryClient();
  const returnPath = safeReturnPath(redirectTo);
  const localizedReturn = localizeHref(returnPath);

  if (auth.getMode() === 'clerk') {
    const ClerkSignIn = auth.ClerkSignIn;
    return (
      <main className="mx-auto flex max-w-md flex-col items-center gap-6 px-6 py-12">
        <h1 className="text-2xl font-semibold tracking-tight">{m.sign_in_heading()}</h1>
        {ClerkSignIn === undefined ? null : (
          <ClerkSignIn path={localizeHref('/sign-in')} redirectUrl={localizedReturn} />
        )}
      </main>
    );
  }

  return (
    <DevSignInForm
      defaultOwnerId={defaultDevOwnerId}
      onSubmit={async (ownerId) => {
        await auth.signInDev(ownerId);
        queryClient.clear();
        authSync.notifySignedIn();
        await router.invalidate();
        await router.navigate({ href: localizedReturn, replace: true });
      }}
    />
  );
}

interface DevSignInFormProps {
  readonly defaultOwnerId: string;
  readonly onSubmit: (ownerId: string) => Promise<void>;
}

function DevSignInForm({ defaultOwnerId, onSubmit }: DevSignInFormProps) {
  const inputId = useId();
  const [ownerId, setOwnerId] = useState(defaultOwnerId);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSubmitting(true);
    setHasFailed(false);
    try {
      await onSubmit(ownerId);
    } catch {
      setHasFailed(true);
      setIsSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex max-w-md flex-col gap-6 px-6 py-12">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{m.sign_in_heading()}</h1>
        <p className="text-muted-foreground text-sm">{m.sign_in_dev_description()}</p>
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <div className="flex flex-col gap-2">
          <label htmlFor={inputId} className="text-sm font-medium">
            {m.sign_in_dev_owner_label()}
          </label>
          <input
            id={inputId}
            name="ownerId"
            type="text"
            required
            value={ownerId}
            onChange={(event) => {
              setOwnerId(event.target.value);
            }}
            className="border-input bg-background ring-offset-background focus-visible:ring-ring flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs focus-visible:ring-2 focus-visible:outline-none"
          />
        </div>
        {hasFailed ? (
          <p role="alert" className="text-destructive text-sm">
            {m.sign_in_dev_failed()}
          </p>
        ) : null}
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? m.sign_in_dev_signing_in() : m.sign_in_dev_submit()}
        </Button>
      </form>
    </main>
  );
}
