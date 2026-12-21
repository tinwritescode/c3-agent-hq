---
title: Observability
description: Sentry isolation, disabled-by-default DSNs, privacy scrubbing, and transport-based tests.
---

Both `apps/api` and `apps/web` report unexpected errors and distributed traces to Sentry (and Web Vitals from the browser), wired through one `observability/` folder per app.

## sentry-behind-observability

Import `@sentry/*` only inside `observability/` (and `apps/web/src/testing/fake-sentry.ts`). Use `@opentelemetry/api` for spans and `ErrorReporter` for errors in the API, and `reportError` in the web app. Load `@sentry/react` lazily through `browser.ts` so the SDK stays out of the first-visit bundle.

**Reason:** Keeping the SDK behind one boundary lets the rest of the codebase stay vendor-neutral, keeps `@sentry/react` out of initial route budgets, and guarantees every event passes the same privacy filters and request-id tagging.

**Enforcer:** `oxlint:eslint/no-restricted-imports`, `ci:affected#Check what each route downloads`

**Bad**

```ts
// apps/web/src/errors/route-error.tsx
import { captureException } from '@sentry/react';

captureException(error);
```

**Good**

```ts
// apps/web/src/errors/route-error.tsx
import { reportError } from '../observability/report-error';

reportError(error);
```

## disabled-without-dsn

Leave `SENTRY_DSN` and `PUBLIC_SENTRY_DSN` empty in local development and CI. When a DSN is empty, neither app loads the Sentry SDK or opens connections to any third-party origin.

**Reason:** Developers and CI must run without credentials or outbound telemetry. When `PUBLIC_SENTRY_DSN` is empty, the Content Security Policy also leaves Sentry's origin closed.

**Enforcer:** `test:apps/api/src/platform/observability/observability.spec.ts#sends nothing without a DSN`, `test:apps/web/src/observability/browser.spec.tsx#sends nothing without a DSN`, `test:apps/web-e2e/src/observability/sentry.spec.ts#without a DSN the page talks to the web app and the API only`

**Bad**

```ts
Sentry.init({ dsn: process.env['SENTRY_DSN'] || 'https://default@sentry.example/1' });
```

**Good**

```ts
if (options.dsn === '') {
  return DISABLED_OBSERVABILITY;
}
```

## report-bugs-with-request-id

Report only unexpected failures (5xx, network failures, uncaught errors, and `428` precondition-required bugs where the web app omitted `If-Match`) and tag every failed request with `request_id`. Do not report expected 4xx user errors such as 401, 403, 404, 412, 422, or 429.

**Reason:** `request_id` links a browser error directly to the API's log line and trace. Reporting expected 4xx responses buries real bugs in noise.

**Enforcer:** `test:apps/api/src/platform/observability/observability.spec.ts#a 500 is one error with its request id, in the trace of the request`, `test:apps/api/src/platform/observability/observability.spec.ts#a refused request is not an error`, `test:apps/web/src/observability/browser.spec.tsx#a failed request is one error with the id the API logged`, `test:apps/web/src/observability/browser.spec.tsx#a 428 is reported as a bug of this app, without the Note`

**Bad**

```ts
if (error instanceof ApiError) {
  reportError(error);
}
```

**Good**

```ts
if (isReportable(error)) {
  reportError(error);
}
```

## no-private-data-in-telemetry

Keep `defaultIntegrations: false` and every `dataCollection` option off. Never send tokens, cookies, Note titles or bodies, search queries, raw database error messages, or element labels (`aria-label`, `title`, `alt`) to Sentry, and name HTTP and page spans by route pattern rather than Note id.

**Reason:** Telemetry leaves the app's database and is readable by operators. Private Note content, search terms, or bearer tokens must never appear in an error event, breadcrumb, or Web Vitals span.

**Enforcer:** `test:apps/api/src/platform/observability/observability.spec.ts#never sends tokens, Note titles, bodies or searches`, `test:apps/api/src/platform/observability/observability.spec.ts#a span is named by the route, not by the Note it reads`, `test:apps/web/src/observability/browser.spec.tsx#never sends a token, a Note or what the Owner searched for`, `test:apps/web/src/observability/browser.spec.tsx#a measured element is not named by its label, which can be a Note title`

**Bad**

```ts
Sentry.init({ dsn, sendDefaultPii: true });
```

**Good**

```ts
Sentry.init({
  dsn,
  ...privacyOptions,
  beforeSendSpan: withoutElementLabels,
  defaultIntegrations: false,
});
```

## test-with-transport-not-mocks

Test Sentry behavior by passing a recording transport (unit and component tests) or pointing the DSN at a local HTTP receiver (E2E tests). Do not mock `@sentry/*`.

**Reason:** Mocking `captureException` only proves our wrapper called a mock; a test transport runs the real SDK, integrations, privacy filters, OpenTelemetry bridge, and envelope serialization end to end.

**Enforcer:** `test:apps/api/src/platform/observability/observability.spec.ts#a request is one trace from the HTTP span to its database queries`, `test:apps/web/src/observability/browser.spec.tsx#sends Web Vitals and names the page by its route`, `test:apps/web-e2e/src/observability/sentry.spec.ts#Sentry gets the failure with its request id, then one trace from the browser to the database`

**Bad**

```ts
vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));
```

**Good**

```ts
const sentry = createFakeSentry();
observeBrowser({ env, router, transport: sentry.transport });
```
