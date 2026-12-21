---
title: Web performance
description: What a route may download, and the browsers the web app is built for.
---

## route-budget

A first visit to a route stays under the budget in `apps/web/bundle-budgets.ts`: every script and stylesheet it needs, after gzip, with the shared entry included. A new route gets the `base` budget by itself. Load a heavy package with `import()` where it is used. If a route needs more from the start, raise its budget in the same pull request and say why.

**Reason:** Pages get heavier one import at a time, and nobody notices a single step. A package imported by a loader, or by the root route, is downloaded on every page.

**Enforcer:** `ci:affected#Check what each route downloads`

**Bad**

```tsx
import { LineChart } from 'recharts';

export function NoteStatistics() {
  return <LineChart data={data} />;
}
```

**Good**

```tsx
import { lazy } from 'react';

const NoteChart = lazy(() => import('./note-chart'));

export function NoteStatistics() {
  return <NoteChart />;
}
```

## browser-support

The web app supports the browsers of Baseline widely available. `browserslist` in `apps/web/package.json` says so, and the build reads its target from there. Do not set `build.target` or `cssTarget` by hand.

**Reason:** Code for older browsers makes every visitor download more, and a second list of browsers drifts from the first. The build rewrites syntax but adds no polyfills, so an API that is not widely available needs a fallback.

**Enforcer:** `test:apps/web/src/browser-support.spec.ts#scripts and styles are built for the browsers of Baseline widely available`

**Bad**

```ts
export default defineConfig({ build: { target: 'es2017' } });
```

**Good**

```ts
export default defineConfig({
  environments: { client: { build: { target: browserTargets(import.meta.dirname) } } },
});
```
