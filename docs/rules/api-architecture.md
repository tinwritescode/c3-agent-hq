---
title: API architecture
description: Vertical slices in apps/api/src/modules and what each layer may import.
---

Each feature of the API is a vertical slice, `apps/api/src/modules/<feature>/`, with three layers:

- `domain/` holds models, business rules and the interfaces the rules need.
- `infrastructure/` implements those interfaces with Prisma, HTTP clients or object storage.
- `presentation/` holds the controller and its DTOs.

`<feature>.module.ts` wires one slice, and `app-bootstrap.ts` picks the adapters. Specs may import any layer.

## domain-imports

In `domain/`, import only domain files, `node:` modules, `platform/logger` and `platform/pagination`. When a rule needs anything else, declare an interface in `domain/` and implement it in `infrastructure/`.

**Reason:** Business rules run in tests within milliseconds, with no server or database, and outlive a change of framework or ORM.

**Enforcer:** `oxlint:c3/slice-layers`

**Bad**

```ts
// modules/note/domain/note.service.ts
import { NotFoundException } from '@nestjs/common';

import type { PrismaService } from '../../../platform/database/prisma.service';
```

**Good**

```ts
// modules/note/domain/note.service.ts
import { NoteNotFoundError } from './note.model';
import type { NoteRepository } from './note.repository';
```

## slice-direction

Point imports inwards: `presentation/` and `infrastructure/` both use `domain/`, never each other. Use another slice only through its `domain/`. Keep `platform/` unaware of `modules/`.

**Reason:** A controller that queries the database skips the ownership and version checks in the domain service. A slice others use only through its domain can be changed or deleted on its own.

**Enforcer:** `oxlint:c3/slice-layers`

**Bad**

```ts
// modules/note/presentation/note.controller.ts
import { PrismaNoteRepository } from '../infrastructure/prisma-note.repository';
```

**Good**

```ts
// modules/note/presentation/note.controller.ts
import { NoteService } from '../domain/note.service';
```
