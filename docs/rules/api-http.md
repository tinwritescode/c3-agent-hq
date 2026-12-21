---
title: API over HTTP
description: Surface tags, wire parity with Go C3 and documented problem responses.
---

## surface-tag

Mark every operation with `@CoreApi()` or `@TsExtension()`, exactly one. The C3 Core API is frozen, so a new operation is a C3 TS Extension (ADR 0007).

**Reason:** The parity script compares only the C3 Core API. An untagged operation is checked by nobody, and a wrongly tagged one fails parity.

**Enforcer:** `test:apps/api/src/openapi-document.spec.ts#tags every operation as exactly one of C3 Core API and C3 TS Extension`

**Bad**

```ts
@Get('export.csv')
exportCsv() {}
```

**Good**

```ts
@Get('export.csv')
@TsExtension()
exportCsv() {}
```

## core-parity

Keep C3 Core API operations identical to Go C3 on the wire: status, headers, body and problem details. Put a new capability in a C3 TS Extension instead.

**Reason:** Clients can switch between the two servers. A change to the shared contract starts in Go C3.

**Enforcer:** `ci:parity#Compare the C3 Core API with Go C3`

**Bad**

```ts
// GET /api/v1/notes/{id} is a C3 Core API operation
return { ...toNoteJson(note), attachments };
```

**Good**

```ts
@Get(':id/attachments')
@TsExtension()
listAttachments() {}
```

## problem-responses

List the problem statuses a handler raises with `@ApiProblemResponses(...)`. Statuses every request can meet, such as 401, 429 and 500, are added for you. When you add a status, add a request that triggers it to the enforcing test.

**Reason:** The generated client types errors from this list. An undocumented status reaches the web app as an unknown error.

**Enforcer:** `test:apps/api/src/openapi-document.spec.ts#reads, writes and client errors`, `test:apps/api/src/openapi-document.spec.ts#server failures and timeouts`

**Bad**

```ts
@Get()
@CoreApi()
list() {
  throw new ProblemDetailsException({ status: HttpStatus.BAD_REQUEST, detail: 'invalid cursor' });
}
```

**Good**

```ts
@Get()
@CoreApi()
@ApiProblemResponses(HttpStatus.BAD_REQUEST)
list() {
  throw new ProblemDetailsException({ status: HttpStatus.BAD_REQUEST, detail: 'invalid cursor' });
}
```

## owner-scoped-note-events

Authenticate the Note Events SSE endpoint with `@RequireBearerAuth()` and subscribe only to `parseOwnerId(principal.user_id)`. Never broadcast one Owner's Note Events to another Owner's connection or accept an owner id from query params.

**Reason:** A shared or query-scoped event stream leaks private Note titles and bodies across Owners over a single open connection.

**Enforcer:** `test:apps/api/src/modules/note/presentation/note-events.spec.ts#streams Note Events only to the authenticated Owner`

**Bad**

```ts
@Get('events')
@TsExtension()
streamEvents(@Query('ownerId') ownerId: string, @Res() res: Response) {
  this.eventBus.subscribe(ownerId, { onEvent: (event) => res.write(formatSseFrame(event)) });
}
```

**Good**

```ts
@Get('events')
@TsExtension()
streamEvents(@CurrentPrincipal() principal: Principal, @Req() req: Request, @Res() res: Response) {
  const ownerId = parseOwnerId(principal.user_id);
  this.eventBus.subscribe(ownerId, { onEvent: (event) => res.write(formatSseFrame(event)) });
}
```

## no-event-replay-store

Do not store or replay missed Note Events on the API (`Last-Event-ID` is ignored). Emit live events only to currently connected streams; reconnecting clients catch up by invalidating cached queries.

**Reason:** Keeping a durable per-Owner replay log adds storage, retention and ordering complexity that the app does not need when query invalidation already fetches authoritative state.

**Enforcer:** `test:apps/api/src/modules/note/presentation/note-events.spec.ts#does not replay missed Note Events when reconnecting with Last-Event-ID`

**Bad**

```ts
@Get('events')
@TsExtension()
streamEvents(@Headers('last-event-id') lastEventId: string | undefined, @Res() res: Response) {
  for (const missed of this.eventStore.since(lastEventId)) {
    res.write(formatSseFrame(missed));
  }
}
```

**Good**

```ts
@Get('events')
@TsExtension()
streamEvents(@CurrentPrincipal() principal: Principal, @Req() req: Request, @Res() res: Response) {
  const ownerId = parseOwnerId(principal.user_id);
  this.eventBus.subscribe(ownerId, { onEvent: (event) => res.write(formatSseFrame(event)) });
}
```

## transactional-import-notifications

Emit Note Import Job completion notifications (`pg_notify`) inside the same PostgreSQL transaction that commits the bulk-copied Notes and marks the job `completed` or `failed`, never outside the transaction or from a fenced stale attempt lease.

**Reason:** Notifying before commit or outside the attempt-fenced update lets sibling devices refetch the Note list before the imported rows exist or react to rolled-back and stale worker attempts.

**Enforcer:** `test:apps/go-engine/internal/importer/worker_test.go#TestWorkerNotifiesOnImportFinished`, `test:apps/api/src/modules/note/infrastructure/pg-note-import-event-source.spec.ts#bridges PostgreSQL NOTIFY payloads into Owner-scoped import.finished Note Events`

**Bad**

```go
// Notifying outside the transaction or without verifying the attempt lease
if err := tx.Commit(ctx); err != nil {
	return 0, err
}
_, _ = w.pool.Exec(ctx, `SELECT pg_notify($1, $2)`, NoteImportFinishedChannel, payload)
```

**Good**

```go
// Same transaction: RETURNING verifies the attempt lease and pg_notify fires only on COMMIT.
if err := notifyImportFinished(ctx, tx, notif); err != nil {
	return 0, fmt.Errorf("notify job completed: %w", err)
}
return int(copied), tx.Commit(ctx)
```
