---
title: API contract
description: Types, schemas, requests and query keys come from the generated contract library.
---

The API owns the contract (ADR 0003). `@c3/api-contract` is generated from its OpenAPI document, and `libs/api-contract/README.md` shows how to use it.

## regenerate

After you change an endpoint or a DTO, run `bunx nx run api-contract:generate` and commit `libs/api-contract/src/generated`. Change that folder only by generating it.

**Reason:** The web app's typecheck then fails in the same pull request that changed the API, not after a deploy.

**Enforcer:** `ci:affected#Check the generated API contract is up to date`

**Bad**

```bash
git add apps/api/src/modules/note/presentation/note.dto.ts
```

**Good**

```bash
bunx nx run api-contract:generate
git add apps/api/src/modules/note/presentation/note.dto.ts libs/api-contract/src/generated
```

## no-hand-written-contract

Take API types, request and response schemas, requests and query keys from `@c3/api-contract`. When you need a variation, derive it with `Pick`, `Omit` or `.extend`.

**Reason:** A hand-written copy still compiles after the API changes. A hand-written query key misses the cache that the generated key fills.

**Enforcer:** `oxlint:c3/no-hand-written-contract`

**Bad**

```ts
interface Note {
  id: string;
  created_at: string;
}
const options = { queryKey: ['notes'], queryFn: () => fetch('/api/v1/notes') };
```

**Good**

```ts
import type { NoteResponseDto } from '@c3/api-contract';
import { listNotesOptions } from '@c3/api-contract/react-query';

type NoteSummary = Pick<NoteResponseDto, 'id' | 'title'>;
const options = listNotesOptions();
```
