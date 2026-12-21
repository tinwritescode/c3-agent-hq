import type { NoteResponseDto } from '@c3/api-contract';
import { zCreateNoteBody } from '@c3/api-contract/zod';
import { useApiClient } from '@c3/web-data-access/api-client';
import { type ApiFailure, apiFailure, mapFieldErrors } from '@c3/web-data-access/errors';
import { CREATE_NOTE_MUTATION_KEY, createTemporaryNoteId } from '@c3/web-data-access/offline-sync';
import { getLocale, m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Button } from '@c3/web-ui/button';
import { revalidateLogic, useForm } from '@tanstack/react-form';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';

import { NOTE_SHEET, NoteBodyField, NoteTitleField } from '../note-fields';

import { clearNoteDraft, loadNoteDraft, NEW_NOTE_DRAFT_KEY, saveNoteDraft } from './note-draft';
import { useCreateNote } from './use-create-note';

const NOTE_FIELDS = ['title', 'body'] as const;

type CreateNoteValues = z.input<typeof zCreateNoteBody>;

const EMPTY_VALUES: CreateNoteValues = { title: '', body: '' };

const zodIssueSchema = z.object({
  code: z.string(),
  origin: z.string().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  message: z.string(),
});

type SubmissionError =
  | { readonly kind: 'invalid'; readonly messages: readonly string[] }
  | { readonly kind: 'failure'; readonly failure: ApiFailure | undefined };

export interface CreateNoteAttachmentControls {
  /** Validates and saves the Note first, returning the saved Note or undefined on validation/API error. */
  readonly saveNoteFirst: () => Promise<NoteResponseDto | undefined>;
  readonly isSavingNote: boolean;
}

export interface CreateNoteFormProps {
  /** Overrides the localStorage key used to persist the Draft (defaults to the new-Note Draft). */
  readonly draftKey?: string;
  /** Optional slot composed by the route to attach files by saving the Note first. */
  readonly renderAttachments?: (controls: CreateNoteAttachmentControls) => ReactNode;
}

/**
 * Form to create a Note: validates with the generated Zod schema (counting Unicode code points),
 * sends an `Idempotency-Key` so retries never duplicate, inserts optimistically with rollback,
 * maps 422 problem details to fields, and keeps the Draft across navigations.
 */
export function CreateNoteForm({
  draftKey = NEW_NOTE_DRAFT_KEY,
  renderAttachments,
}: CreateNoteFormProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const createNote = useCreateNote();
  const isSaving = createNote.isPending && !createNote.isPaused;
  const [submissionError, setSubmissionError] = useState<SubmissionError | undefined>(undefined);

  const headingId = useId();
  const titleId = useId();
  const titleErrorId = useId();
  const bodyId = useId();
  const bodyErrorId = useId();

  // Kept in refs so retries of unchanged input reuse the same Idempotency-Key while edits rotate it.
  const idempotencyKeyRef = useRef<string | undefined>(undefined);
  const trackedValuesRef = useRef<CreateNoteValues>(EMPTY_VALUES);
  const inFlightRef = useRef(false);

  const defaultSubmitMeta: { readonly onCreated?: (note: NoteResponseDto) => void } = {};

  const form = useForm({
    defaultValues: EMPTY_VALUES,
    onSubmitMeta: defaultSubmitMeta,
    validationLogic: revalidateLogic(),
    validators: { onDynamic: zCreateNoteBody },
    listeners: {
      onChange: ({ formApi }) => {
        const title = formApi.state.values.title;
        const body = formApi.state.values.body ?? '';
        const previous = trackedValuesRef.current;
        if (title === previous.title && body === (previous.body ?? '')) {
          return;
        }
        trackedValuesRef.current = { title, body };
        const nextKey = crypto.randomUUID();
        idempotencyKeyRef.current = nextKey;
        saveNoteDraft(draftKey, { title, body, idempotencyKey: nextKey });
        setSubmissionError(undefined);
      },
    },
    onSubmit: async ({ value, meta }) => {
      if (inFlightRef.current || isSaving) {
        return;
      }
      inFlightRef.current = true;

      const idempotencyKey = idempotencyKeyRef.current ?? crypto.randomUUID();
      idempotencyKeyRef.current = idempotencyKey;
      setSubmissionError(undefined);

      for (const field of NOTE_FIELDS) {
        form.setFieldMeta(field, (prev) => ({
          ...prev,
          errorMap: { ...prev.errorMap, onServer: undefined },
        }));
      }

      if (queryClient.getMutationDefaults(CREATE_NOTE_MUTATION_KEY).mutationFn === undefined) {
        const { registerOfflineNoteMutations } =
          await import('@c3/web-data-access/offline-mutations');
        registerOfflineNoteMutations(queryClient, client);
      }

      const parsed = zCreateNoteBody.parse(value);
      const variables = {
        tempId: createTemporaryNoteId(),
        title: parsed.title,
        body: parsed.body ?? '',
        idempotencyKey,
        createdAt: new Date().toISOString(),
      };

      // When offline, enqueue the paused create mutation immediately and reset the form so the
      // Owner can keep creating or editing Unsynced Notes without blocking on reconnect.
      if (!onlineManager.isOnline()) {
        createNote.mutate({ ...variables, queuedOffline: true });
        createNote.reset();
        clearNoteDraft(draftKey);
        trackedValuesRef.current = EMPTY_VALUES;
        idempotencyKeyRef.current = undefined;
        form.reset(EMPTY_VALUES);
        inFlightRef.current = false;
        return;
      }

      try {
        const created = await createNote.mutateAsync({ ...variables, queuedOffline: false });
        meta.onCreated?.(created);
        clearNoteDraft(draftKey);
        trackedValuesRef.current = EMPTY_VALUES;
        idempotencyKeyRef.current = undefined;
        form.reset(EMPTY_VALUES);
      } catch (error: unknown) {
        const failure = apiFailure(error);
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
      } finally {
        inFlightRef.current = false;
      }
    },
  });

  // Restore any saved Draft after mount so SSR and initial client hydration stay identical.
  useEffect(() => {
    const saved = loadNoteDraft(draftKey);
    if (saved === undefined) {
      return;
    }
    trackedValuesRef.current = { title: saved.title, body: saved.body };
    idempotencyKeyRef.current = saved.idempotencyKey;
    form.reset({ title: saved.title, body: saved.body });
  }, [draftKey, form]);

  const handleDiscard = () => {
    clearNoteDraft(draftKey);
    trackedValuesRef.current = EMPTY_VALUES;
    idempotencyKeyRef.current = undefined;
    setSubmissionError(undefined);
    form.reset(EMPTY_VALUES);
  };

  const saveNoteFirst = async (): Promise<NoteResponseDto | undefined> => {
    let created: NoteResponseDto | undefined;
    await form.handleSubmit({
      onCreated: (note) => {
        created = note;
      },
    });
    return created;
  };

  return (
    <section aria-labelledby={headingId} className={`shadow-raised ${NOTE_SHEET}`}>
      <form
        noValidate
        className="flex flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void form.handleSubmit();
        }}
      >
        <div className="flex min-h-12 items-center justify-between gap-2 pt-2 pr-3 pl-5">
          <h2 id={headingId} className="text-muted-foreground text-sm font-medium">
            {m.create_note_heading()}
          </h2>
          <form.Subscribe
            selector={({ values }) => values.title !== '' || (values.body ?? '') !== ''}
          >
            {(hasDraft) =>
              hasDraft ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground"
                  disabled={isSaving}
                  onClick={handleDiscard}
                >
                  {m.create_note_discard_draft()}
                </Button>
              ) : null
            }
          </form.Subscribe>
        </div>

        {submissionError !== undefined ? (
          <div className="px-3 pt-1 pb-3">
            <FailureAlert error={submissionError} />
          </div>
        ) : null}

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
            return (
              <NoteTitleField
                id={titleId}
                errorId={titleErrorId}
                name={field.name}
                label={m.create_note_title_label()}
                placeholder={m.create_note_title_placeholder()}
                value={field.state.value}
                errors={formatFieldErrors(field.state.meta.errors)}
                countLabel={m.create_note_char_count}
                className="pt-1 pb-2 text-lg"
                onBlur={field.handleBlur}
                onChange={field.handleChange}
              />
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
            return (
              <NoteBodyField
                id={bodyId}
                errorId={bodyErrorId}
                name={field.name}
                label={m.create_note_body_label()}
                placeholder={m.create_note_body_placeholder()}
                value={field.state.value ?? ''}
                errors={formatFieldErrors(field.state.meta.errors)}
                countLabel={m.create_note_char_count}
                className="min-h-32 pt-1 pb-5 text-sm lg:max-h-[45vh]"
                onBlur={field.handleBlur}
                onChange={field.handleChange}
              />
            );
          }}
        </form.Field>

        <div className="bg-surface flex flex-wrap items-center gap-x-2 gap-y-3 border-t px-3 py-3">
          {renderAttachments?.({ saveNoteFirst, isSavingNote: isSaving })}
          <Button type="submit" disabled={isSaving} className="ml-auto">
            {isSaving ? m.create_note_saving() : m.create_note_submit()}
          </Button>
        </div>
      </form>
    </section>
  );
}

function FailureAlert({ error }: { readonly error: SubmissionError }) {
  if (error.kind === 'invalid') {
    const description =
      error.messages.length > 0 ? error.messages.join(' ') : m.create_note_invalid();
    return (
      <Alert variant="destructive">
        <AlertTitle>{m.create_note_error_title()}</AlertTitle>
        <AlertDescription>
          <p>{description}</p>
        </AlertDescription>
      </Alert>
    );
  }

  const { description, showRequestId } = failureMessage(error.failure);
  const requestId = showRequestId ? error.failure?.requestId : undefined;
  return (
    <Alert variant="destructive">
      <AlertTitle>{m.create_note_error_title()}</AlertTitle>
      <AlertDescription>
        <p>{description}</p>
        {requestId ? (
          <p className="font-mono text-xs">{m.create_note_request_id({ requestId })}</p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function failureMessage(failure: ApiFailure | undefined): {
  readonly description: string;
  readonly showRequestId: boolean;
} {
  switch (failure?.kind) {
    case 'server':
      return { description: m.create_note_error_server(), showRequestId: true };
    case 'network':
      return { description: m.create_note_error_network(), showRequestId: true };
    case 'conflict':
      return { description: m.create_note_error_conflict(), showRequestId: true };
    case 'rate-limited':
      return { description: m.create_note_error_rate_limited(), showRequestId: false };
    case 'unauthorized':
      return { description: m.create_note_error_unauthorized(), showRequestId: false };
    case 'forbidden':
      return { description: m.create_note_error_forbidden(), showRequestId: true };
    case 'invalid':
      return { description: m.create_note_invalid(), showRequestId: false };
    case 'not-found':
    case 'precondition-required':
    case 'rejected':
    case undefined:
      return { description: m.create_note_error_unexpected(), showRequestId: true };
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
      formatted.push(m.create_note_title_required());
    } else if (
      issue.code === 'too_big' &&
      issue.origin === 'string' &&
      issue.maximum !== undefined
    ) {
      formatted.push(m.create_note_max_length({ max: formatNumber(issue.maximum) }));
    } else {
      formatted.push(issue.message);
    }
  }
  return formatted;
}
