import type { NoteResponseDto } from '@c3/api-contract';
import { getNoteOptions, getNoteQueryKey, listNotesQueryKey } from '@c3/api-contract/react-query';
import { zCreateNoteBody, zUpdateNoteBody } from '@c3/api-contract/zod';
import { useApiClient } from '@c3/web-data-access/api-client';
import { type ApiFailure, apiFailure, mapFieldErrors } from '@c3/web-data-access/errors';
import {
  createTemporaryNoteId,
  isTemporaryNoteId,
  mergeEditIntoPendingCreate,
  mergeEditIntoPendingUpdate,
  type OfflineNoteResolution,
  type PreservedOfflineDraft,
  registerOfflineNoteMutations,
} from '@c3/web-data-access/offline-mutations';
import { getLocale, m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Button } from '@c3/web-ui/button';
import { Input } from '@c3/web-ui/input';
import { Label } from '@c3/web-ui/label';
import { Textarea } from '@c3/web-ui/textarea';
import { revalidateLogic, useForm } from '@tanstack/react-form';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';

import { codePointLength } from '../create-note/note-draft';
import { useCreateNote } from '../create-note/use-create-note';
import { type NoteListCache, removeNoteFromList } from '../note-cache';

import { DeletedNoteDialog } from './deleted-note-dialog';
import { EditConflictDialog } from './edit-conflict-dialog';
import {
  clearEditNoteDraft,
  type EditNoteDraft,
  formatNoteEtag,
  saveEditNoteDraft,
} from './edit-note-draft';
import { useUpdateNote } from './use-update-note';

const NOTE_FIELDS = ['title', 'body'] as const;
const TITLE_MAX_CODE_POINTS = 120;
const BODY_MAX_CODE_POINTS = 5000;

type EditNoteValues = z.input<typeof zUpdateNoteBody>;

interface PreservedDraft {
  readonly title: string;
  readonly body: string;
  readonly fromVersion: number;
}

type SubmissionError =
  | { readonly kind: 'invalid'; readonly messages: readonly string[] }
  | { readonly kind: 'failure'; readonly failure: ApiFailure | undefined };

type EditorDialog = 'conflict' | 'deleted-elsewhere';

const zodIssueSchema = z.object({
  code: z.string(),
  origin: z.string().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  message: z.string(),
});

export interface NoteEditorProps {
  readonly note: NoteResponseDto;
  readonly initialDraft: EditNoteDraft | undefined;
  readonly pendingResolution?: OfflineNoteResolution | undefined;
  readonly initialPreservedDraft?: PreservedOfflineDraft | undefined;
  readonly onClearResolution?: ((options?: { readonly keepEditing?: boolean }) => void) | undefined;
  readonly onFinishEditing: () => void;
  readonly onDeleted?: (() => void | Promise<void>) | undefined;
  readonly onSavedAsNewNote?: ((created: NoteResponseDto) => void | Promise<void>) | undefined;
}

/**
 * Lazy-loaded Note editor form with `If-Match` optimistic locking, Edit Conflict resolution
 * (load newest with Draft kept alongside, or confirmed Overwrite), offline mutation merging, and
 * 404 Draft recovery.
 */
export default function NoteEditor({
  note,
  initialDraft,
  pendingResolution,
  initialPreservedDraft,
  onClearResolution,
  onFinishEditing,
  onDeleted,
  onSavedAsNewNote,
}: NoteEditorProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  registerOfflineNoteMutations(queryClient, client);
  const updateNote = useUpdateNote();
  const createNote = useCreateNote();
  const isSaving = updateNote.isPending && !updateNote.isPaused;
  const isCreating = createNote.isPending && !createNote.isPaused;

  const initialTitle = pendingResolution?.title ?? initialDraft?.title ?? note.title;
  const initialBody = pendingResolution?.body ?? initialDraft?.body ?? note.body;
  const initialBaseVersion =
    pendingResolution?.baseVersion ?? initialDraft?.baseVersion ?? note.version;

  const [baseVersion, setBaseVersion] = useState(initialBaseVersion);
  const [activeDialog, setActiveDialog] = useState<EditorDialog | null>(
    pendingResolution?.kind ?? null,
  );
  const [conflictSession, setConflictSession] = useState(0);
  const [preservedDraft, setPreservedDraft] = useState<PreservedDraft | null>(
    initialPreservedDraft ?? null,
  );
  const [isLoadingNewest, setIsLoadingNewest] = useState(false);
  const [isOverwriting, setIsOverwriting] = useState(false);
  const [submissionError, setSubmissionError] = useState<SubmissionError | undefined>(undefined);
  const [saveAsNewFailure, setSaveAsNewFailure] = useState<ApiFailure | undefined>(undefined);

  const editHeadingId = useId();
  const titleId = useId();
  const titleErrorId = useId();
  const bodyId = useId();
  const bodyErrorId = useId();
  const draftAsideHeadingId = useId();

  const baseVersionRef = useRef(baseVersion);
  const trackedValuesRef = useRef<EditNoteValues>({ title: initialTitle, body: initialBody });
  const saveAsNewKeyRef = useRef<string | undefined>(
    pendingResolution?.kind === 'deleted-elsewhere' ? crypto.randomUUID() : undefined,
  );
  const inFlightRef = useRef(false);

  useEffect(() => {
    baseVersionRef.current = baseVersion;
  }, [baseVersion]);

  useEffect(() => {
    if (pendingResolution === undefined) {
      return;
    }
    // Persist the conflicting offline Draft to localStorage so a reload never loses the Owner's edits.
    saveEditNoteDraft(note.id, {
      title: pendingResolution.title,
      body: pendingResolution.body,
      baseVersion: pendingResolution.baseVersion,
    });
  }, [note.id, pendingResolution]);

  const applySaveError = (error: unknown): void => {
    const failure = apiFailure(error);
    if (failure?.kind === 'conflict') {
      setSubmissionError(undefined);
      setConflictSession((count) => count + 1);
      setActiveDialog('conflict');
      return;
    }
    if (failure?.kind === 'not-found') {
      setSubmissionError(undefined);
      setSaveAsNewFailure(undefined);
      saveAsNewKeyRef.current = crypto.randomUUID();
      setActiveDialog('deleted-elsewhere');
      return;
    }
    if (failure?.kind === 'invalid') {
      const mapped = mapFieldErrors(failure.fields, NOTE_FIELDS);
      let mappedCount = 0;
      for (const field of NOTE_FIELDS) {
        const messages = mapped.fields[field];
        if (messages !== undefined && messages.length > 0) {
          mappedCount += messages.length;
          form.setFieldMeta(field, (prev) => ({
            ...prev,
            errorMap: { ...prev.errorMap, onServer: messages },
          }));
        }
      }
      if (mapped.unmapped.length > 0 || mappedCount === 0) {
        setSubmissionError({ kind: 'invalid', messages: mapped.unmapped });
      }
      return;
    }
    setSubmissionError({ kind: 'failure', failure });
  };

  const initialValues: EditNoteValues = { title: initialTitle, body: initialBody };

  const form = useForm({
    defaultValues: initialValues,
    validationLogic: revalidateLogic(),
    validators: { onDynamic: zUpdateNoteBody },
    listeners: {
      onChange: ({ formApi }) => {
        const title = formApi.state.values.title ?? '';
        const body = formApi.state.values.body ?? '';
        const previous = trackedValuesRef.current;
        if (title === (previous.title ?? '') && body === (previous.body ?? '')) {
          return;
        }
        trackedValuesRef.current = { title, body };
        saveAsNewKeyRef.current = undefined;
        setSubmissionError(undefined);
        if (title === note.title && body === note.body && baseVersionRef.current === note.version) {
          clearEditNoteDraft(note.id);
        } else {
          saveEditNoteDraft(note.id, { title, body, baseVersion: baseVersionRef.current });
        }
      },
    },
    onSubmit: async ({ value }) => {
      if (inFlightRef.current || isSaving) {
        return;
      }
      inFlightRef.current = true;
      setSubmissionError(undefined);

      for (const field of NOTE_FIELDS) {
        form.setFieldMeta(field, (prev) => ({
          ...prev,
          errorMap: { ...prev.errorMap, onServer: undefined },
        }));
      }

      const parsed = zUpdateNoteBody.parse(value);
      const nextTitle = parsed.title ?? value.title ?? '';
      const nextBody = parsed.body ?? value.body ?? '';

      // Edits to an Unsynced Note merge into its pending create so reconnect sends one POST.
      if (isTemporaryNoteId(note.id)) {
        mergeEditIntoPendingCreate(queryClient, client, {
          tempId: note.id,
          title: nextTitle,
          body: nextBody,
        });
        clearEditNoteDraft(note.id);
        trackedValuesRef.current = { title: nextTitle.trim(), body: nextBody.trim() };
        setPreservedDraft(null);
        setActiveDialog(null);
        onFinishEditing();
        inFlightRef.current = false;
        return;
      }

      // While offline, queue (or coalesce) the edit with the Note Version it started from.
      if (!onlineManager.isOnline()) {
        const merged = mergeEditIntoPendingUpdate(queryClient, client, {
          id: note.id,
          title: nextTitle,
          body: nextBody,
        });
        if (!merged) {
          updateNote.mutate({
            id: note.id,
            title: nextTitle,
            body: nextBody,
            baseVersion: baseVersionRef.current,
            ifMatch: formatNoteEtag(baseVersionRef.current),
            queuedOffline: true,
          });
          updateNote.reset();
        }
        clearEditNoteDraft(note.id);
        trackedValuesRef.current = { title: nextTitle.trim(), body: nextBody.trim() };
        setPreservedDraft(null);
        setActiveDialog(null);
        onFinishEditing();
        inFlightRef.current = false;
        return;
      }

      try {
        const updated = await updateNote.mutateAsync({
          id: note.id,
          title: nextTitle,
          body: nextBody,
          baseVersion: baseVersionRef.current,
          ifMatch: formatNoteEtag(baseVersionRef.current),
          queuedOffline: false,
        });
        clearEditNoteDraft(note.id);
        onClearResolution?.();
        baseVersionRef.current = updated.version;
        setBaseVersion(updated.version);
        trackedValuesRef.current = { title: updated.title, body: updated.body };
        setPreservedDraft(null);
        setActiveDialog(null);
        onFinishEditing();
      } catch (error: unknown) {
        applySaveError(error);
      } finally {
        inFlightRef.current = false;
      }
    },
  });

  const handleCancelEdit = () => {
    clearEditNoteDraft(note.id);
    onClearResolution?.();
    setPreservedDraft(null);
    setSubmissionError(undefined);
    setActiveDialog(null);
    onFinishEditing();
  };

  const handleLoadNewestVersion = async (): Promise<void> => {
    if (isLoadingNewest) {
      return;
    }
    setIsLoadingNewest(true);
    const currentDraft: PreservedDraft = {
      title: form.state.values.title ?? '',
      body: form.state.values.body ?? '',
      fromVersion: baseVersionRef.current,
    };

    try {
      // Bypass query staleTime because an Edit Conflict proved our cached Note Version is stale.
      const newest = await queryClient.query({
        ...getNoteOptions({ client, path: { id: note.id } }),
        staleTime: 0,
      });
      clearEditNoteDraft(note.id);
      onClearResolution?.({ keepEditing: true });
      baseVersionRef.current = newest.version;
      setBaseVersion(newest.version);
      trackedValuesRef.current = { title: newest.title, body: newest.body };
      form.reset({ title: newest.title, body: newest.body });
      setPreservedDraft(currentDraft);
      setActiveDialog(null);
    } catch (error: unknown) {
      const failure = apiFailure(error);
      if (failure?.kind === 'not-found') {
        setSaveAsNewFailure(undefined);
        saveAsNewKeyRef.current = crypto.randomUUID();
        setActiveDialog('deleted-elsewhere');
      } else {
        setActiveDialog(null);
        setSubmissionError({ kind: 'failure', failure });
      }
    } finally {
      setIsLoadingNewest(false);
    }
  };

  const handleConfirmOverwrite = async (): Promise<void> => {
    if (isOverwriting || isSaving) {
      return;
    }
    setIsOverwriting(true);
    setSubmissionError(undefined);

    try {
      const value = form.state.values;
      const parsed = zUpdateNoteBody.parse(value);
      const updated = await updateNote.mutateAsync({
        id: note.id,
        title: parsed.title ?? value.title ?? '',
        body: parsed.body ?? value.body ?? '',
        baseVersion: baseVersionRef.current,
        ifMatch: '*',
        queuedOffline: false,
      });
      clearEditNoteDraft(note.id);
      onClearResolution?.();
      baseVersionRef.current = updated.version;
      setBaseVersion(updated.version);
      trackedValuesRef.current = { title: updated.title, body: updated.body };
      setPreservedDraft(null);
      setActiveDialog(null);
      onFinishEditing();
    } catch (error: unknown) {
      setActiveDialog(null);
      applySaveError(error);
    } finally {
      setIsOverwriting(false);
    }
  };

  const handleSaveDraftAsNewNote = async (): Promise<void> => {
    if (isCreating) {
      return;
    }
    setSaveAsNewFailure(undefined);
    const idempotencyKey = saveAsNewKeyRef.current ?? crypto.randomUUID();
    saveAsNewKeyRef.current = idempotencyKey;

    try {
      const parsed = zCreateNoteBody.parse({
        title: form.state.values.title ?? '',
        body: form.state.values.body ?? '',
      });
      const created = await createNote.mutateAsync({
        tempId: createTemporaryNoteId(),
        title: parsed.title,
        body: parsed.body ?? '',
        idempotencyKey,
        createdAt: new Date().toISOString(),
        queuedOffline: false,
      });

      clearEditNoteDraft(note.id);
      onClearResolution?.();
      const listKey = listNotesQueryKey({ client });
      queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
        removeNoteFromList(current, note.id),
      );
      queryClient.setQueryData<NoteResponseDto>(
        getNoteQueryKey({ client, path: { id: created.id } }),
        created,
      );
      setActiveDialog(null);
      setPreservedDraft(null);
      onFinishEditing();
      await onSavedAsNewNote?.(created);
      if (onSavedAsNewNote !== undefined) {
        queryClient.removeQueries({ queryKey: getNoteQueryKey({ client, path: { id: note.id } }) });
      }
    } catch (error: unknown) {
      const failure = apiFailure(error);
      if (failure?.kind === 'invalid') {
        setActiveDialog(null);
        applySaveError(error);
        return;
      }
      setSaveAsNewFailure(failure);
    }
  };

  const handleDiscardDeletedDraft = async (): Promise<void> => {
    clearEditNoteDraft(note.id);
    onClearResolution?.();
    const listKey = listNotesQueryKey({ client });
    queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
      removeNoteFromList(current, note.id),
    );
    void queryClient.invalidateQueries({ queryKey: listKey });
    setActiveDialog(null);
    setPreservedDraft(null);
    onFinishEditing();
    await onDeleted?.();
    if (onDeleted !== undefined) {
      queryClient.removeQueries({ queryKey: getNoteQueryKey({ client, path: { id: note.id } }) });
    }
  };

  const saveAsNewErrorInfo =
    saveAsNewFailure === undefined ? undefined : saveFailureMessage(saveAsNewFailure);

  return (
    <>
      <div className={preservedDraft !== null ? 'grid gap-6 md:grid-cols-2' : 'flex flex-col'}>
        <section aria-labelledby={editHeadingId} className="rounded-lg border p-4">
          <h2 id={editHeadingId} className="mb-4 text-base font-medium">
            {m.note_detail_edit_heading()}
          </h2>

          <form
            noValidate
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void form.handleSubmit();
            }}
          >
            {submissionError !== undefined ? <SaveFailureAlert error={submissionError} /> : null}

            <form.Field
              name="title"
              listeners={{
                onChange: ({ fieldApi }) => {
                  if (fieldApi.state.meta.errorMap.onServer !== undefined) {
                    fieldApi.setMeta((prev) => ({
                      ...prev,
                      errorMap: { ...prev.errorMap, onServer: undefined },
                    }));
                  }
                },
              }}
            >
              {(field) => {
                const errors = formatFieldErrors(field.state.meta.errors);
                const hasError = errors.length > 0;
                const value = field.state.value ?? '';
                const count = codePointLength(value);
                return (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <Label htmlFor={titleId}>{m.note_detail_title_label()}</Label>
                      <span
                        className={
                          count > TITLE_MAX_CODE_POINTS
                            ? 'text-destructive text-xs tabular-nums'
                            : 'text-muted-foreground text-xs tabular-nums'
                        }
                      >
                        {m.note_detail_char_count({
                          count: formatNumber(count),
                          max: formatNumber(TITLE_MAX_CODE_POINTS),
                        })}
                      </span>
                    </div>
                    <Input
                      id={titleId}
                      name={field.name}
                      value={value}
                      placeholder={m.note_detail_title_placeholder()}
                      aria-invalid={hasError}
                      aria-describedby={hasError ? titleErrorId : undefined}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                    />
                    {hasError ? (
                      <p id={titleErrorId} role="alert" className="text-destructive text-sm">
                        {errors.join(' ')}
                      </p>
                    ) : null}
                  </div>
                );
              }}
            </form.Field>

            <form.Field
              name="body"
              listeners={{
                onChange: ({ fieldApi }) => {
                  if (fieldApi.state.meta.errorMap.onServer !== undefined) {
                    fieldApi.setMeta((prev) => ({
                      ...prev,
                      errorMap: { ...prev.errorMap, onServer: undefined },
                    }));
                  }
                },
              }}
            >
              {(field) => {
                const errors = formatFieldErrors(field.state.meta.errors);
                const hasError = errors.length > 0;
                const value = field.state.value ?? '';
                const count = codePointLength(value);
                return (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <Label htmlFor={bodyId}>{m.note_detail_body_label()}</Label>
                      <span
                        className={
                          count > BODY_MAX_CODE_POINTS
                            ? 'text-destructive text-xs tabular-nums'
                            : 'text-muted-foreground text-xs tabular-nums'
                        }
                      >
                        {m.note_detail_char_count({
                          count: formatNumber(count),
                          max: formatNumber(BODY_MAX_CODE_POINTS),
                        })}
                      </span>
                    </div>
                    <Textarea
                      id={bodyId}
                      name={field.name}
                      value={value}
                      placeholder={m.note_detail_body_placeholder()}
                      aria-invalid={hasError}
                      aria-describedby={hasError ? bodyErrorId : undefined}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                    />
                    {hasError ? (
                      <p id={bodyErrorId} role="alert" className="text-destructive text-sm">
                        {errors.join(' ')}
                      </p>
                    ) : null}
                  </div>
                );
              }}
            </form.Field>

            <form.Subscribe selector={(state) => state.values}>
              {(values) => {
                const hasUnsavedChanges =
                  (values.title ?? '') !== note.title ||
                  (values.body ?? '') !== note.body ||
                  baseVersion !== note.version;
                return (
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={isSaving}
                      onClick={handleCancelEdit}
                    >
                      {hasUnsavedChanges
                        ? m.note_detail_discard_draft()
                        : m.note_detail_cancel_edit()}
                    </Button>
                    <Button type="submit" disabled={isSaving}>
                      {isSaving ? m.note_detail_saving() : m.note_detail_save_button()}
                    </Button>
                  </div>
                );
              }}
            </form.Subscribe>
          </form>
        </section>

        {preservedDraft !== null ? (
          <aside
            aria-labelledby={draftAsideHeadingId}
            className="bg-muted/40 flex flex-col gap-4 rounded-lg border p-4"
          >
            <div className="flex items-start justify-between gap-2">
              <h2 id={draftAsideHeadingId} className="text-base font-medium">
                {m.note_detail_draft_aside_heading({ version: preservedDraft.fromVersion })}
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setPreservedDraft(null);
                }}
              >
                {m.note_detail_draft_aside_dismiss()}
              </Button>
            </div>
            <p className="text-muted-foreground text-xs/relaxed">
              {m.note_detail_draft_aside_hint()}
            </p>
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground text-xs font-medium">
                {m.note_detail_draft_aside_title_label()}
              </span>
              <p className="bg-background rounded-md border px-3 py-2 text-sm font-medium">
                {preservedDraft.title}
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground text-xs font-medium">
                {m.note_detail_draft_aside_body_label()}
              </span>
              {preservedDraft.body ? (
                <div className="bg-background rounded-md border px-3 py-2 text-sm/relaxed whitespace-pre-wrap">
                  {preservedDraft.body}
                </div>
              ) : (
                <p className="text-muted-foreground text-sm italic">
                  {m.note_detail_draft_aside_empty_body()}
                </p>
              )}
            </div>
          </aside>
        ) : null}
      </div>

      <EditConflictDialog
        key={conflictSession}
        open={activeDialog === 'conflict'}
        baseVersion={baseVersion}
        isLoadingNewest={isLoadingNewest}
        isOverwriting={isOverwriting}
        onLoadNewest={() => {
          void handleLoadNewestVersion();
        }}
        onConfirmOverwrite={() => {
          void handleConfirmOverwrite();
        }}
        onCancel={() => {
          onClearResolution?.({ keepEditing: true });
          setActiveDialog(null);
        }}
      />

      <DeletedNoteDialog
        open={activeDialog === 'deleted-elsewhere'}
        isSavingAsNew={isCreating}
        errorMessage={saveAsNewErrorInfo?.description}
        requestId={saveAsNewErrorInfo?.showRequestId ? saveAsNewFailure?.requestId : undefined}
        onSaveAsNew={() => {
          void handleSaveDraftAsNewNote();
        }}
        onDiscard={() => {
          void handleDiscardDeletedDraft();
        }}
        onCancel={() => {
          onClearResolution?.({ keepEditing: true });
          setActiveDialog(null);
        }}
      />
    </>
  );
}

function SaveFailureAlert({ error }: { readonly error: SubmissionError }) {
  if (error.kind === 'invalid') {
    const description =
      error.messages.length > 0 ? error.messages.join(' ') : m.note_detail_invalid();
    return (
      <Alert variant="destructive">
        <AlertTitle>{m.note_detail_error_title()}</AlertTitle>
        <AlertDescription>
          <p>{description}</p>
        </AlertDescription>
      </Alert>
    );
  }

  const { description, showRequestId } = saveFailureMessage(error.failure);
  const requestId = showRequestId ? error.failure?.requestId : undefined;
  return (
    <Alert variant="destructive">
      <AlertTitle>{m.note_detail_error_title()}</AlertTitle>
      <AlertDescription>
        <p>{description}</p>
        {requestId ? <p className="text-xs">{m.note_detail_request_id({ requestId })}</p> : null}
      </AlertDescription>
    </Alert>
  );
}

function saveFailureMessage(failure: ApiFailure | undefined): {
  readonly description: string;
  readonly showRequestId: boolean;
} {
  switch (failure?.kind) {
    case 'server':
      return { description: m.note_detail_error_server(), showRequestId: true };
    case 'network':
      return { description: m.note_detail_error_network(), showRequestId: true };
    case 'rate-limited':
      return { description: m.note_detail_error_rate_limited(), showRequestId: false };
    case 'unauthorized':
      return { description: m.note_detail_error_unauthorized(), showRequestId: false };
    case 'forbidden':
      return { description: m.note_detail_error_forbidden(), showRequestId: true };
    case 'invalid':
      return { description: m.note_detail_invalid(), showRequestId: false };
    // 428 (precondition-required) is a client bug reported to Sentry, never shown as a user error.
    case 'precondition-required':
    case 'conflict':
    case 'not-found':
    case 'rejected':
    case undefined:
      return { description: m.note_detail_error_unexpected(), showRequestId: true };
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat(getLocale()).format(value);
}

function formatFieldErrors(errors: readonly unknown[]): string[] {
  const formatted: string[] = [];
  for (const error of errors) {
    if (error === undefined || error === null) {
      continue;
    }
    if (typeof error === 'string') {
      formatted.push(error);
      continue;
    }
    if (Array.isArray(error)) {
      formatted.push(...formatFieldErrors(error));
      continue;
    }
    const issue = zodIssueSchema.safeParse(error).data;
    if (issue === undefined) {
      continue;
    }
    if (issue.code === 'too_small' && issue.origin === 'string') {
      formatted.push(m.note_detail_title_required());
    } else if (
      issue.code === 'too_big' &&
      issue.origin === 'string' &&
      issue.maximum !== undefined
    ) {
      formatted.push(m.note_detail_max_length({ max: formatNumber(issue.maximum) }));
    } else {
      formatted.push(issue.message);
    }
  }
  return formatted;
}
