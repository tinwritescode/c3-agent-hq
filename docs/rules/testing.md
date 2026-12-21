---
title: Testing
description: Focused tests, real dependencies and free ports.
---

These rules apply to every test in the repo.

## no-focused-tests

Commit tests without `.only`. To run one test, pass its name: `bun test --test-name-pattern "<name>"`.

**Reason:** One `.only` skips the rest of the file, and the run still passes on your machine.

**Enforcer:** `oxlint:vitest/no-focused-tests`

**Bad**

```ts
test.only('replays the first response', async () => {});
```

**Good**

```ts
test('replays the first response', async () => {});
```

## real-dependencies

Run what can run locally: PostgreSQL 16, MinIO, the API itself. Where a test must be fast, use the in-memory adapter of a domain interface.

**Reason:** A mocked client repeats our own assumptions back to us. Locking, constraints and timeouts fail only against the real thing.

**Enforcer:** `manual`

**Bad**

```ts
spyOn(prisma.note, 'findMany').mockResolvedValue([]);
```

**Good**

```ts
const repository = new PrismaNoteRepository(prisma);
expect(await repository.list({ query })).toEqual([]);
```

## free-ports

Bind servers in tests to port 0 and read the port the system chose.

**Reason:** Test runs happen side by side, in several worktrees and in CI. A fixed port makes them fail each other.

**Enforcer:** `manual`

**Bad**

```ts
await app.listen(8080);
```

**Good**

```ts
const server = await startTestServer();
await fetch(`${server.baseUrl}/healthz`);
```
