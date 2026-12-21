---
title: Web forms and mutations
description: Generated schemas with code point limits, 422 field mapping, idempotent creates, optimistic rollback and Draft persistence.
---

Forms live in `libs/web-feature-*`, validate with TanStack Form and the generated Zod schemas from `@c3/api-contract/zod`, and turn every mutation failure into an `ApiFailure`.

## generated-form-schema

Validate forms with TanStack Form and the generated schema from `@c3/api-contract/zod` (which counts string limits in Unicode code points via `maxCodePoints`). Never write a second schema by hand or set HTML `maxLength` on text inputs.

**Reason:** HTML `maxLength` and Zod's `.max()` count UTF-16 code units, so they reject emoji titles the API accepts. A hand-written schema drifts when the API changes.

**Enforcer:** `oxlint:c3/no-hand-written-contract`, `test:libs/web-feature-notes/src/create-note/create-note-form.spec.tsx#counts title and body limits in Unicode code points like the API`

**Bad**

```tsx
<Input maxLength={120} />
```

**Good**

```tsx
import { zCreateNoteBody } from '@c3/api-contract/zod';
import { revalidateLogic, useForm } from '@tanstack/react-form';

const form = useForm({
  defaultValues: { title: '', body: '' },
  validationLogic: revalidateLogic(),
  validators: { onDynamic: zCreateNoteBody },
});
```

## map-field-errors

When `apiFailure(error)` has `kind === 'invalid'`, map `failure.fields` (`body.<field>`) onto the matching form fields with `mapFieldErrors`, and show any unmapped entries at the top of the form. Clear a field's server error as soon as the Owner edits it.

**Reason:** Field errors belong next to the field the Owner must fix, and an error whose location does not match a field must never be silently dropped.

**Enforcer:** `test:libs/web-feature-notes/src/create-note/create-note-form.spec.tsx#maps 422 problem details to the matching fields`

**Bad**

```tsx
if (failure?.kind === 'invalid') {
  setBanner(failure.detail);
}
```

**Good**

```tsx
if (failure?.kind === 'invalid') {
  const mapped = mapFieldErrors(failure.fields, ['title', 'body'] as const);
  for (const [field, messages] of Object.entries(mapped.fields)) {
    form.setFieldMeta(field, (prev) => ({
      ...prev,
      errorMap: { ...prev.errorMap, onServer: messages },
    }));
  }
}
```

## idempotent-creates

Send an `Idempotency-Key` header on every create mutation. Reuse the same key when retrying unchanged input, and rotate to a new key whenever the Owner edits the Draft or after the create succeeds.

**Reason:** A retried or double-clicked save then replays the first Note instead of creating a duplicate, while an edited retry never collides with a different payload hash (`422`).

**Enforcer:** `test:apps/web-e2e/src/notes/create-note.spec.ts#a double-clicked or retried save sends one Idempotency-Key and creates only one Note`, `test:libs/web-feature-notes/src/create-note/create-note-form.spec.tsx#reuses the same Idempotency-Key on retry and rotates it after an edit`

**Bad**

```tsx
// Generates a new key on every click, so a retry creates a duplicate Note.
await createNote.mutateAsync({ body: value, headers: { 'Idempotency-Key': crypto.randomUUID() } });
```

**Good**

```tsx
const idempotencyKey = idempotencyKeyRef.current ?? crypto.randomUUID();
idempotencyKeyRef.current = idempotencyKey;
await createNote.mutateAsync({ body: value, headers: { 'Idempotency-Key': idempotencyKey } });
```

## optimistic-rollback

In an optimistic mutation, cancel and snapshot the affected queries in `onMutate`, restore every snapshot in `onError`, and tell the Owner why the save failed (with the request id when they cannot fix it, and never the API's `detail`). Keep the Draft in the form until `onSuccess`.

**Reason:** If a save fails, the screen must never leave behind a phantom Note or wipe out what the Owner typed.

**Enforcer:** `test:libs/web-feature-notes/src/create-note/create-note-form.spec.tsx#rolls back the optimistic Note and explains the failure with the request id on a 5xx`

**Bad**

```tsx
onMutate: (variables) => {
  form.reset();
  queryClient.setQueriesData({ queryKey: listNotesQueryKey({ client }) }, prepend(variables));
},
```

**Good**

```tsx
onMutate: async (variables) => {
  const listKey = listNotesQueryKey({ client });
  await queryClient.cancelQueries({ queryKey: listKey });
  const previous = queryClient.getQueriesData<NoteListCache>({ queryKey: listKey });
  queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
    prependNote(current, optimisticNote),
  );
  return { previous };
},
onError: (_error, _variables, context) => {
  for (const [queryKey, data] of context?.previous ?? []) {
    queryClient.setQueryData(queryKey, data);
  }
},
```

## persist-draft

Persist unsaved form values as a Draft on the device, parse what comes back from storage with Zod, restore it in an effect after mount (never during the initial render), and clear it once the save succeeds.

**Reason:** Reading `localStorage` during the first render causes a hydration mismatch with the server-rendered HTML, and unvalidated JSON from storage can crash the form.

**Enforcer:** `test:apps/web-e2e/src/notes/create-note.spec.ts#a Draft survives leaving and returning to the form, then clears once saved`

**Bad**

```tsx
const form = useForm({
  defaultValues: JSON.parse(localStorage.getItem('draft') ?? '{}'),
});
```

**Good**

```tsx
useEffect(() => {
  const saved = loadNoteDraft(draftKey);
  if (saved !== undefined) {
    form.reset({ title: saved.title, body: saved.body });
  }
}, [draftKey, form]);
```

## conditional-updates

Every Note update sends an `If-Match` header carrying the strong ETag (`"<version>"`) of the Note Version the edit started from. Handle `412` and `409` (`failure.kind === 'conflict'`) with the Edit Conflict dialog — never auto-merge — and treat `428` (`failure.kind === 'precondition-required'`) as a client bug reported to Sentry, never as a user error.

**Reason:** Without `If-Match`, editing from two devices silently overwrites the newer Note Version. Auto-merging prose invents text the Owner never wrote, and surfacing `428` as a user error blames the Owner for a missing header only our code controls.

**Enforcer:** `test:libs/web-feature-notes/src/note-detail/note-detail.spec.tsx#sends If-Match with the Note Version's strong ETag when saving an edit`, `test:libs/web-feature-notes/src/note-detail/note-detail.spec.tsx#412 opens the Edit Conflict dialog and loads the newest Version with the Draft kept alongside`, `test:libs/web-feature-notes/src/note-detail/note-detail.spec.tsx#a 428 is reported through reportError and never shown as a user error`, `test:apps/web-e2e/src/notes/edit-delete-note.spec.ts#two devices resolve an Edit Conflict by loading the newest Version with the Draft kept alongside`

**Bad**

```ts
await updateNote({
  client,
  path: { id },
  body: { title, body },
  throwOnError: true,
});
```

**Good**

```ts
await updateNote({
  client,
  path: { id },
  body: { title, body },
  headers: { 'If-Match': formatNoteEtag(baseVersion) },
  throwOnError: true,
});
```

## confirm-destructive-actions

Require an explicit confirmation dialog before sending `DELETE /api/v1/notes/:id` or an Overwrite (`PATCH` with `If-Match: "*"`). Never send `If-Match: "*"` on the first click of an Edit Conflict dialog.

**Reason:** Deleting a Note and Overwriting newer changes from another device both discard data permanently; a single misclick must never trigger either request.

**Enforcer:** `test:libs/web-feature-notes/src/note-detail/note-detail.spec.tsx#409 opens the Edit Conflict dialog and sends If-Match: * only after explicit Overwrite confirmation`, `test:libs/web-feature-notes/src/note-detail/note-detail.spec.tsx#deleting a Note requires confirmation before sending DELETE`, `test:apps/web-e2e/src/notes/edit-delete-note.spec.ts#two devices resolve an Edit Conflict with an explicitly confirmed Overwrite`

**Bad**

```tsx
<Button onClick={() => updateNote.mutate({ id, title, body, ifMatch: '*' })}>
  {m.edit_conflict_dialog_overwrite()}
</Button>
```

**Good**

```tsx
<Button onClick={() => setConfirmingOverwrite(true)}>{m.edit_conflict_dialog_overwrite()}</Button>
```

## recover-deleted-note-draft

When saving an edited Note returns `404 Not Found` (`failure.kind === 'not-found'`), keep the Owner's Draft intact and offer two explicit choices: save the Draft as a new Note (with an `Idempotency-Key`) or discard it.

**Reason:** Navigating straight to a not-found error page throws away everything the Owner typed while the Note was deleted on another device.

**Enforcer:** `test:libs/web-feature-notes/src/note-detail/note-detail.spec.tsx#a 404 while saving lets the Owner save the Draft as a new Note`, `test:libs/web-feature-notes/src/note-detail/note-detail.spec.tsx#a 404 while saving lets the Owner discard the Draft`, `test:apps/web-e2e/src/notes/edit-delete-note.spec.ts#saving a Note deleted on another device lets the Owner save the Draft as a new Note or discard it`

**Bad**

```ts
if (failure?.kind === 'not-found') {
  await navigate({ to: '/notes' });
}
```

**Good**

```ts
if (failure?.kind === 'not-found') {
  saveAsNewKeyRef.current = crypto.randomUUID();
  setActiveDialog('deleted-elsewhere');
}
```
