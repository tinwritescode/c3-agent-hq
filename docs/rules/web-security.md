---
title: Web security
description: The Content Security Policy, its nonce, and the headers every response carries.
---

`apps/web` sends a strict Content Security Policy and the usual security headers. `src/security/` holds both.

## csp-sources-in-one-place

A feature that talks to another origin adds one entry to `cspSourcesOf` in `apps/web/src/security/csp-sources.ts`, built from the feature's own environment variable. Do not write your own deployment's origin into the code, and do not change the base policy in `csp.ts` for a feature.

**Reason:** One list shows everything the app may load. An origin read from the environment is right in every deployment, and one that is not configured stays blocked.

**Enforcer:** `test:apps/web/src/security/csp.spec.ts#with only the API, everything else must come from the app itself`, `test:apps/web-e2e/src/security/csp.spec.ts#fails when its page has one`

**Bad**

```ts
['connect-src', [SELF, 'https:']],
```

**Good**

```ts
function storageSources({ PUBLIC_STORAGE_URL }: PublicEnv): CspSources {
  const { origin } = new URL(PUBLIC_STORAGE_URL);
  return { 'connect-src': [origin], 'img-src': [origin] };
}
```

## nonce-for-inline-code

Let the router write inline code, because it adds the nonce: `scripts` or `styles` in a route's `head`, or `<ScriptOnce>` for a script that must run before the page shows. Give a library its `nonce` option. Do not use inline event handlers in HTML, `eval`, or a `style` prop that the server renders. Use a hash only for HTML that is not rendered per request, and write the reason next to it.

**Reason:** Browsers block all of these. A nonce is new for each response, so a script an attacker gets into the page cannot carry it.

**Enforcer:** `test:apps/web-e2e/src/security/csp.spec.ts#every script on the page carries a nonce that is new for each response`, `test:apps/web-e2e/src/security/csp.spec.ts#fails when its page has one`

**Bad**

```tsx
<div style={{ width: `${percent}%` }} />
```

**Good**

```tsx
<progress value={percent} max={100} />
```

## watched-browser-contexts

In an E2E test, import `test` from `src/harness` and get pages from the `page`, `context` or `openDevice` fixture, never from `browser.newContext()`. Only a test about the policy takes the `cspViolations` fixture and empties it.

**Reason:** These fixtures fail the test when the policy blocked anything on any page. A blocked request often breaks nothing the test looks at, so a page without them hides it.

**Enforcer:** `oxlint:eslint/no-restricted-properties`, `oxlint:eslint/no-restricted-imports`

**Bad**

```ts
const context = await browser.newContext();
const phone = await context.newPage();
```

**Good**

```ts
const phone = await openDevice();
```

## headers-on-every-response

Put a header that is the same for every response in `apps/web/src/security/headers.ts`. Nitro sends it with pages, redirects, errors and static files.

**Reason:** Static files never reach Start's middleware, so a header set there is missing from every script and image.

**Enforcer:** `test:apps/web-e2e/src/security/headers.spec.ts#pages, redirects, errors and static files all carry the security headers`

**Bad**

```ts
export const nosniff = createMiddleware().server(({ next }) => {
  setResponseHeader('X-Content-Type-Options', 'nosniff');
  return next();
});
```

**Good**

```ts
export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
} as const;
```

## csrf-on-server-functions

Register TanStack Start's `createCsrfMiddleware` for server functions in `apps/web/src/start.ts`.

**Reason:** Server functions are same-origin RPC endpoints that may mutate cookies or server state. Without Origin and `Sec-Fetch-Site` verification, another site can trigger them with the browser's cookies.

**Enforcer:** `test:apps/web/src/security/csrf.spec.ts#rejects a cross-site POST to a server function with 403`, `test:apps/web-e2e/src/security/csrf.spec.ts#a cross-site POST to a server function is rejected with 403`

**Bad**

```ts
export const startInstance = createStart(() => ({
  requestMiddleware: [cspMiddleware, localeMiddleware],
}));
```

**Good**

```ts
export const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === 'serverFn',
});

export const startInstance = createStart(() => ({
  requestMiddleware: [csrfMiddleware, cspMiddleware, localeMiddleware, authMiddleware],
}));
```
