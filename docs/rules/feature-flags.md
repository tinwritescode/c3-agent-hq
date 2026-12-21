---
title: Feature flags
description: Vendor-neutral evaluation through OpenFeature, validated environment defaults, and testing both states.
---

Feature flags use OpenFeature with an environment-backed provider by default (`PUBLIC_FEATURE_FLAGS` in `apps/web`, `FEATURE_FLAGS` in `apps/api`). A vendor provider can replace the default in one composition root without changing routes, features or controllers.

## vendor-neutral-sdk

Evaluate flags through `@c3/web-data-access/feature-flags` (`useFeatureFlag`, `<FeatureFlag>`, `context.flags`) on the web app and `platform/feature-flags` (`FEATURE_FLAGS_TOKEN`) on the API. Import `@openfeature/*` or a vendor's OpenFeature provider only inside the adapter folders (`libs/web-data-access/src/feature-flags/`, `apps/web/src/flags/`, `apps/api/src/platform/feature-flags/`).

**Reason:** Routes, feature libraries and controllers then stay free of untyped flag strings and vendor lock-in. Swapping from environment-backed flags to a vendor provider touches one composition file.

**Enforcer:** `oxlint:c3/no-direct-feature-flag-sdk`

**Bad**

```tsx
import { OpenFeature } from '@openfeature/web-sdk';

export function ImportLink() {
  return OpenFeature.getClient().getBooleanValue('note-import', true) ? (
    <Link to="/notes/import" />
  ) : null;
}
```

**Good**

```tsx
import { FeatureFlag } from '@c3/web-data-access/feature-flags';

export function ImportLink() {
  return (
    <FeatureFlag flag="note-import">
      <Link to="/notes/import" />
    </FeatureFlag>
  );
}
```

## validated-flag-overrides

Declare every flag and its default in `FEATURE_FLAG_DEFAULTS` (`libs/web-data-access/src/feature-flags/flags.ts` and `apps/api/src/platform/feature-flags/flags.ts`) and reject unknown flag names or non-boolean values in `PUBLIC_FEATURE_FLAGS` and `FEATURE_FLAGS` at startup.

**Reason:** A mistyped environment override such as `notes-import=false` would silently leave the feature on unless startup validation catches it.

**Enforcer:** `test:libs/web-data-access/src/feature-flags/feature-flags.spec.tsx#rejects unknown flag names and invalid values`, `test:apps/web/src/env/env.spec.ts#rejects unknown feature flags in PUBLIC_FEATURE_FLAGS`, `test:apps/api/src/platform/feature-flags/feature-flags.spec.ts#rejects unknown flag names and invalid values`

**Bad**

```ts
const enabled = process.env['PUBLIC_FEATURE_FLAGS']?.includes('note-import=false') ? false : true;
```

**Good**

```ts
import { parseFeatureFlagsEnv } from '@c3/web-data-access/feature-flags';

const overrides = parseFeatureFlagsEnv(env.PUBLIC_FEATURE_FLAGS);
```

## test-both-flag-states

Every feature gated by a flag has E2E coverage for both the enabled and disabled states, including direct navigation to gated routes and direct requests to gated API endpoints.

**Reason:** Hiding a button without guarding the route or endpoint leaves a half-disabled feature behind, and a flag whose off state is never exercised breaks silently.

**Enforcer:** `test:apps/web-e2e/src/flags/feature-flags.spec.ts#note-import flag enables Note Import on web and API when on`, `test:apps/web-e2e/src/flags/feature-flags.spec.ts#note-import flag hides UI, returns 404 on /notes/import and disables API import endpoints when off`

**Bad**

```ts
test('import notes works', async ({ page }) => {
  await page.goto('/notes/import');
  await expect(page.getByRole('heading', { name: 'Import Notes' })).toBeVisible();
});
```

**Good**

```ts
test('note-import flag hides UI, returns 404 on /notes/import and disables API import endpoints when off', async ({
  openDevice,
  owner,
  stack,
}) => {
  const web = await startWeb({
    apiUrl: stack.apiUrl,
    jwtSecret: stack.jwtSecret,
    env: { PUBLIC_FEATURE_FLAGS: 'note-import=false' },
  });
  try {
    const page = await openDevice({ baseURL: web.address, owner });
    const response = await page.goto('/notes/import');
    expect(response?.status()).toBe(404);
  } finally {
    await web.stop();
  }
});
```
