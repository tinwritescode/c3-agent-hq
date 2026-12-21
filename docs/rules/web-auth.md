---
title: Web authentication
description: Route guards in beforeLoad, safe return paths, production dev-token refusal, and 403 pages.
---

`apps/web/src/auth/` handles signing in with `@clerk/tanstack-react-start` in production and with a local HS256 dev token in development and tests.

## guard-in-before-load

Protect private routes in `beforeLoad` with `requireSignedIn` (such as on `apps/web/src/routes/notes/route.tsx`), never inside a component effect.

**Reason:** Checking auth in `beforeLoad` redirects before any loader calls the API or any private UI renders, sending an HTTP 307 on the server and preserving the return path.

**Enforcer:** `test:apps/web/src/auth/auth-guards.spec.tsx#a signed-out visitor is sent to sign in with a return path`, `test:apps/web-e2e/src/auth/sign-in.spec.ts#following a link while signed out returns the Owner to it after signing in`

**Bad**

```tsx
function NotesPage() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!signedIn) void navigate({ to: '/sign-in' });
  }, [signedIn, navigate]);
  return <NoteList />;
}
```

**Good**

```tsx
export const Route = createFileRoute('/notes')({
  beforeLoad: ({ context, location }) => requireSignedIn({ context, location }),
  component: Outlet,
});
```

## safe-return-path

Sanitize every post-sign-in `redirect` search parameter through `safeReturnPath` before navigating back. Reject external origins, protocol-relative URLs, backslashes, control characters, and `/sign-in` itself.

**Reason:** An unchecked `redirect` parameter is an open redirect that can send a signed-in Owner to another site, or trap them in a sign-in loop.

**Enforcer:** `test:apps/web/src/auth/return-path.spec.ts#rejects external origins and redirect loops`

**Bad**

```tsx
await router.navigate({ href: search.redirect ?? '/notes' });
```

**Good**

```tsx
await router.navigate({ href: localizeHref(safeReturnPath(search.redirect)), replace: true });
```

## no-dev-token-in-production

Select `AUTH_MODE=clerk` or `AUTH_MODE=dev-token` explicitly from the environment, and refuse to start `AUTH_MODE=dev-token` in production (`APP_ENV=production`, `VERCEL_ENV=production`, or `NODE_ENV=production` when `APP_ENV` is unset).

**Reason:** Dev token mode signs local HS256 JWTs for any Owner ID without Clerk. Refusing it at startup prevents deploying an authentication bypass.

**Enforcer:** `test:apps/web/src/env/env.spec.ts#refuses dev-token in production`, `test:apps/web-e2e/src/auth/sign-in.spec.ts#the built server refuses to start in dev-token mode when APP_ENV is production`

**Bad**

```ts
const mode = process.env['AUTH_MODE'] ?? 'dev-token';
```

**Good**

```ts
if (mode === 'dev-token' && isProductionEnvironment(environment)) {
  throw new Error('AUTH_MODE=dev-token is refused in production');
}
```

## forbidden-page-for-403

Handle `failure.kind === 'forbidden'` (HTTP 403) in `RouteError` with `<Forbidden />`, explaining that the Owner is not allowed to view the page and linking back to `/notes` without a retry button.

**Reason:** Retrying a 403 cannot succeed, and a generic error page makes a permissions check look like a bug.

**Enforcer:** `test:apps/web/src/errors/route-error.spec.tsx#a 403 shows the forbidden page instead of a retry button`

**Bad**

```tsx
case 'forbidden':
  return { title: m.route_error_unexpected_title(), description: m.route_error_unexpected_description() };
```

**Good**

```tsx
if (failure?.kind === 'forbidden') {
  return <Forbidden requestId={failure.requestId} />;
}
```
