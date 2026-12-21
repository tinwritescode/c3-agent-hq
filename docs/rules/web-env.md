---
title: Web environment
description: Where environment variables are read, what the browser may see, and the example file.
---

These rules cover `apps/web` and its libraries. The first one covers the API too.

## env-module

Read `process.env` and `import.meta.env` only in `src/env/`, or `src/config/config.ts` in the API. Add the variable to the schema there and import the parsed value. `import.meta.env.SSR` is allowed anywhere: it is a build flag, not configuration.

**Reason:** A schema checks every variable once, when the server starts. A variable read elsewhere is first missed by a request in production.

**Enforcer:** `oxlint:c3/no-env-outside-module`

**Bad**

```ts
const apiUrl = process.env['PUBLIC_API_URL'] ?? 'http://localhost:8080';
```

**Good**

```ts
import { publicEnv } from '../env/public-env';

const { PUBLIC_API_URL } = publicEnv();
```

## server-only-modules

Name a module that uses a secret `*.server.ts`, and reach it from shared code only through `createServerFn` or `createIsomorphicFn`.

**Reason:** The build then fails when the browser bundle would include it. Without the suffix, nothing notices.

**Enforcer:** `ci:affected#Lint, typecheck, test and build affected projects`

**Bad**

```ts
// src/auth/dev-token/request.ts
import { serverEnv } from '../../env/env';
```

**Good**

```ts
// src/auth/dev-token/request.server.ts
import { serverEnv } from '../../env/env.server';
```

## env-example

List every variable of the schema in `.env.example`, with a value that works on a new machine and no real secret.

**Reason:** `cp .env.example .env` is the whole setup. A variable missing from it costs each newcomer a failed start.

**Enforcer:** `test:apps/web/src/env/env.spec.ts#lists exactly the variables of the schema`, `test:apps/api/src/config/config.spec.ts#names no variable that neither the API nor docker-compose.yml reads`

**Bad**

```bash
# JWT_SECRET: ask a teammate
```

**Good**

```bash
# The API's JWT_SECRET and JWT_ISSUER
JWT_SECRET=dev-only-change-me-in-production-32bytes
```
