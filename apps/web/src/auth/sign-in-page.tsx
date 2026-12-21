import { localizeHref, m } from '@c3/web-i18n';
import { BrandMark } from '@c3/web-ui/brand-mark';
import { Button } from '@c3/web-ui/button';
import { Input } from '@c3/web-ui/input';
import { Label } from '@c3/web-ui/label';
import { useQueryClient } from '@tanstack/react-query';
import { useRouteContext, useRouter } from '@tanstack/react-router';
import { type ReactNode, type SyntheticEvent, useId, useState } from 'react';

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
      <SignInLayout>
        {ClerkSignIn === undefined ? null : (
          <ClerkSignIn path={localizeHref('/sign-in')} redirectUrl={localizedReturn} />
        )}
      </SignInLayout>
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
    <SignInLayout description={m.sign_in_dev_description()}>
      <form
        className="bg-card shadow-raised flex w-full flex-col gap-5 rounded-2xl border p-6"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor={inputId}>{m.sign_in_dev_owner_label()}</Label>
          <Input
            id={inputId}
            name="ownerId"
            type="text"
            required
            value={ownerId}
            onChange={(event) => {
              setOwnerId(event.target.value);
            }}
          />
        </div>
        {hasFailed ? (
          <p role="alert" className="text-danger-foreground text-sm">
            {m.sign_in_dev_failed()}
          </p>
        ) : null}
        <Button type="submit" size="lg" disabled={isSubmitting}>
          {isSubmitting ? m.sign_in_dev_signing_in() : m.sign_in_dev_submit()}
        </Button>
      </form>
    </SignInLayout>
  );
}

interface SignInLayoutProps {
  readonly description?: string;
  readonly children: ReactNode;
}

function SignInLayout({ description, children }: SignInLayoutProps) {
  return (
    <main className="mx-auto flex min-h-[75vh] w-full max-w-md flex-col items-center justify-center gap-8 px-4 py-12">
      <div className="flex flex-col items-center gap-3 text-center">
        <BrandMark className="mb-2 size-11" />
        <h1 className="text-3xl font-semibold tracking-tight">{m.sign_in_heading()}</h1>
        {description === undefined ? null : (
          <p className="text-muted-foreground max-w-xs text-sm/relaxed text-pretty">
            {description}
          </p>
        )}
      </div>
      {children}
    </main>
  );
}
