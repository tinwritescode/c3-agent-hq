---
title: API attachments
description: Object storage port boundaries, presign-then-confirm verification, version isolation, private expiring links, and background cleanup.
---

Attachments are a C3 TS Extension (ADR 0007). File bytes move directly between the browser and S3-compatible object storage (ADR 0008), and Attachments never change the Note Version (ADR 0010).

## object-storage-port

Keep S3 SDK imports (`@aws-sdk/*`) inside `infrastructure/` behind the domain-owned `ObjectStoragePort` interface, with `MemoryObjectStorage` for fast tests and `S3ObjectStorage` for MinIO and production S3/R2.

**Reason:** Domain rules and HTTP tests run in milliseconds with zero network or SDK mocks, while the real S3 adapter is verified directly against MinIO.

**Enforcer:** `oxlint:c3/slice-layers`, `test:apps/api/src/modules/attachment/infrastructure/s3-object-storage.spec.ts#presigns upload, verifies object metadata, and issues expiring private download URL against real MinIO`

**Bad**

```ts
// modules/attachment/domain/attachment.service.ts
import { S3Client } from '@aws-sdk/client-s3';
```

**Good**

```ts
// modules/attachment/domain/attachment.service.ts
import type { ObjectStoragePort } from './object-storage.port';
```

## presign-then-confirm

Issue a presigned `PUT` URL for a declared filename, size and MIME type, and never mark an Attachment `ready` until `headObject` verifies the stored object exists and satisfies the 10 MB, 10-per-Note and `png/jpeg/webp/gif/pdf/txt` limits at both presign and confirm.

**Reason:** Checking limits only on presign lets a client skip upload or upload a different object; re-checking at confirm guarantees every ready Attachment matches its stored object and enforces the per-Note cap under concurrency.

**Enforcer:** `test:apps/api/src/modules/attachment/presentation/attachment.controller.spec.ts#enforces 10 MB size, allowed types, and 10 attachments per note at presign and confirm`, `test:apps/api/src/modules/attachment/presentation/attachment.controller.spec.ts#rejects confirm when object is missing or violates limits`

**Bad**

```ts
// Marking an Attachment ready during presign without checking storage
const attachment = await repo.createReady({ ownerId, noteId, filename, contentType, sizeBytes });
```

**Good**

```ts
const stored = await this.storage.headObject({ key: attachment.storageKey, signal: cmd.signal });
if (!stored) {
  throw new AttachmentObjectMissingError();
}
```

## attachments-preserve-note-version

Adding, confirming, or removing an Attachment must never increment the Note Version (ADR 0010).

**Reason:** Attaching or removing a file on one device must not cause an Edit Conflict for someone editing the Note's text on another device.

**Enforcer:** `test:apps/api/src/modules/attachment/presentation/attachment.controller.spec.ts#adding an Attachment does not change the Note Version`, `test:apps/api/src/modules/attachment/presentation/attachment.controller.spec.ts#removing an Attachment deletes it, schedules background object removal, and preserves Note Version`

**Bad**

```sql
UPDATE notes SET version = version + 1 WHERE id = $1;
```

**Good**

```sql
UPDATE attachments SET status = 'ready', confirmed_at = $2, updated_at = $2 WHERE id = $1;
```

## private-expiring-downloads

Keep object storage buckets private and serve ready Attachments only through presigned download URLs valid for 5 minutes (300 seconds) with `Cache-Control: no-store`.

**Reason:** Private buckets prevent unauthenticated access by URL guessing, and short-lived non-cached presigned URLs limit exposure if a link is shared.

**Enforcer:** `test:apps/api/src/modules/attachment/presentation/attachment.controller.spec.ts#issues a 5-minute presigned download URL only for ready Attachments`

**Bad**

```ts
return { url: `https://bucket.example.com/${attachment.storageKey}` };
```

**Good**

```ts
safeSetHeader({ res, req, name: 'Cache-Control', value: 'no-store' });
return this.storage.presignDownload({
  key: attachment.storageKey,
  filename: attachment.filename,
  contentType: attachment.contentType,
  expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
});
```

## background-object-cleanup

When removing an Attachment or deleting a Note, delete the database record(s) first and remove the corresponding storage object(s) asynchronously in the background via `AttachmentObjectCleanup`, never failing the HTTP response on transient object-storage errors.

**Reason:** Blocking `DELETE` requests on S3 latency slows down the Owner and causes a storage hiccup to break Note deletion, while forgetting to collect storage keys before a Note's `ON DELETE CASCADE` leaves orphaned objects in object storage.

**Enforcer:** `test:apps/api/src/modules/attachment/presentation/attachment.controller.spec.ts#removing an Attachment deletes it, schedules background object removal, and preserves Note Version`, `test:apps/api/src/modules/attachment/presentation/attachment.controller.spec.ts#deleting a Note removes its Attachments and deletes their objects in the background`, `test:apps/api/src/modules/attachment/infrastructure/s3-object-storage.spec.ts#removes attachment objects on attachment delete, note delete, and 24-hour pending cleanup against real MinIO`

**Bad**

```ts
// Deleting the Note without collecting storage keys first leaks objects in S3/MinIO
await this.noteRepo.delete({ ownerId, id: noteId });
```

**Good**

```ts
const storageKeys = await this.attachmentCleanup.listStorageKeysForNote({ ownerId, noteId });
await this.repo.delete({ ownerId, id: noteId });
await this.attachmentCleanup.onNoteDeleted({ ownerId, noteId, storageKeys });
```

## expire-pending-attachments

Reap Pending Attachments older than 24 hours together with their stored objects, deleting the stored object before deleting the `pending` row so storage failures never orphan objects and `ready` Attachments are never removed.

**Reason:** Abandoned presigned uploads accumulate rows and storage bytes over time; deleting the row before the object would lose track of the storage key if S3 is temporarily unreachable.

**Enforcer:** `test:apps/api/src/modules/attachment/domain/attachment.service.spec.ts#removes Pending Attachments older than 24 hours with their objects and preserves fresh or ready ones`, `test:apps/api/src/modules/attachment/domain/attachment.service.spec.ts#keeps an expired Pending Attachment row for retry when storage delete fails, and retries background deletes`, `test:apps/api/src/modules/attachment/infrastructure/s3-object-storage.spec.ts#removes attachment objects on attachment delete, note delete, and 24-hour pending cleanup against real MinIO`

**Bad**

```sql
DELETE FROM attachments WHERE status = 'pending' AND created_at < NOW() - INTERVAL '24 hours';
-- Stored objects in S3/MinIO were never removed.
```

**Good**

```ts
await this.storage.deleteObject({ key: item.storageKey, signal });
await this.attachmentRepo.deletePendingById({ id: item.id, signal, timeoutMs });
```

## emit-attachment-event-only-when-ready

Publish an `attachment.added` Note Event only after `headObject` verification and `markReady` succeed, never during `presign` for a Pending Attachment and never a second time on an idempotent re-confirm.

**Reason:** Broadcasting Pending Attachments before object verification would show broken entries on sibling devices for uploads that were never completed or failed size and MIME checks.

**Enforcer:** `test:apps/api/src/modules/attachment/domain/attachment.service.spec.ts#publishes attachment.added only once when confirmed ready and never on presign`, `test:apps/api/src/modules/note/presentation/note-events.spec.ts#streams attachment.added, attachment.removed, and import.finished only to the authenticated Owner`

**Bad**

```ts
// Publishing during presign before the browser uploads or verifies the object
const attachment = await this.attachmentRepo.createPending({ attachment: pending });
this.events?.publish({ type: 'attachment.added', ownerId: cmd.ownerId, attachment });
```

**Good**

```ts
if (attachment.status === 'ready') {
  return attachment;
}
const confirmed = await this.attachmentRepo.markReady({ ... });
this.events?.publish({
  type: 'attachment.added',
  ownerId: confirmed.ownerId,
  attachment: confirmed,
});
```
