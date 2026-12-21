import { m } from '@c3/web-i18n';
import { createFileRoute, Outlet } from '@tanstack/react-router';
import { z } from 'zod';

import { redirectIfSignedIn } from '../../auth/route-guard';
import { SignInPage } from '../../auth/sign-in-page';
import { pageHead } from '../../seo/page-head';

const signInSearchSchema = z.object({
  redirect: z.string().optional(),
});

export const Route = createFileRoute('/sign-in')({
  validateSearch: signInSearchSchema,
  beforeLoad: ({ context, search }) => redirectIfSignedIn({ context, redirectTo: search.redirect }),
  loader: async ({ context: { auth } }) => ({
    defaultDevOwnerId:
      auth.getMode() === 'dev-token' ? await auth.getDefaultDevOwnerId() : undefined,
  }),
  head: () =>
    pageHead({
      title: m.sign_in_title(),
      description: m.sign_in_description(),
    }),
  component: SignInRoute,
});

function SignInRoute() {
  const { redirect } = Route.useSearch();
  const { defaultDevOwnerId } = Route.useLoaderData();
  return (
    <>
      <SignInPage redirectTo={redirect} defaultDevOwnerId={defaultDevOwnerId} />
      <Outlet />
    </>
  );
}
