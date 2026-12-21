---
title: TypeScript
description: Unknown over any, awaited promises, exhaustive switches and reasoned lint disables.
---

These rules apply to every `.ts` and `.tsx` file.

## no-any

Type data from outside as `unknown` and parse it with a Zod schema. Derive the type from the schema.

**Reason:** `any` turns off checking for everything it touches, so a wrong shape surfaces far from where it came in.

**Enforcer:** `oxlint:typescript/no-explicit-any`, `oxlint:typescript/no-unsafe-assignment`, `oxlint:typescript/no-unsafe-member-access`, `oxlint:typescript/no-unsafe-argument`, `oxlint:typescript/no-unsafe-call`, `oxlint:typescript/no-unsafe-return`

**Bad**

```ts
const job = (await response.json()) as any;
return job.status;
```

**Good**

```ts
const job = importJobSchema.parse(await response.json());
return job.status;
```

## no-floating-promises

Await or return every promise. When the work must outlive the caller, write `void` and handle the failure inside.

**Reason:** A floating promise loses its error, and the test or request ends before the work does.

**Enforcer:** `oxlint:typescript/no-floating-promises`, `oxlint:typescript/no-misused-promises`

**Bad**

```ts
store.release(key);
```

**Good**

```ts
await store.release(key);
```

## exhaustive-switch

Handle every member of a union in a `switch`. When the function needs a `default`, assign the value to `const _exhaustive: never` there.

**Reason:** Adding an error kind or an event kind then breaks the build at each place that must handle it.

**Enforcer:** `oxlint:typescript/switch-exhaustiveness-check`

**Bad**

```ts
switch (error.kind) {
  case 'not-found':
    return 404;
}
return 500;
```

**Good**

```ts
switch (error.kind) {
  case 'not-found':
    return 404;
  case 'conflict':
    return 412;
  default: {
    const _exhaustive: never = error.kind;
    throw new Error(`unhandled error kind: ${String(_exhaustive)}`);
  }
}
```

## disable-reason

Name the lint rule you disable, and say why after `--`, on the narrowest scope.

**Reason:** A blanket disable hides the next problem on that line. The reason tells the next reader when the disable can go.

**Enforcer:** `oxlint:c3/require-disable-reason`

**Bad**

```ts
// oxlint-disable-next-line
return client.legacyFetch(url);
```

**Good**

```ts
// oxlint-disable-next-line typescript/no-deprecated -- the replacement ships in v5
return client.legacyFetch(url);
```
