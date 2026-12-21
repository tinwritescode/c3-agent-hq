import type { NoteResponseDto } from '@c3/api-contract';
import { zCreateNoteBody } from '@c3/api-contract/zod';
import { useApiClient } from '@c3/web-data-access/api-client';
import { type ApiFailure, apiFailure, mapFieldErrors } from '@c3/web-data-access/errors';
import { CREATE_NOTE_MUTATION_KEY, createTemporaryNoteId } from '@c3/web-data-access/offline-sync';
import { getLocale, m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Button } from '@c3/web-ui/button';
import { Input } from '@c3/web-ui/input';
import { Label } from '@c3/web-ui/label';
import { Textarea } from '@c3/web-ui/textarea';
import { revalidateLogic, useForm } from '@tanstack/react-form';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';

import {
  clearNoteDraft,
  codePointLength,
  loadNoteDraft,
  NEW_NOTE_DRAFT_KEY,
  saveNoteDraft,
} from './note-draft';
import { useCreateNote } from './use-create-note';

const NOTE_FIELDS = ['title', 'body'] as const;
const TITLE_MAX_CODE_POINTS = 120;
const BODY_MAX_CODE_POINTS = 5000;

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
    <section aria-labelledby={headingId} className="rounded-lg border p-4">
      <h2 id={headingId} className="mb-4 text-base font-medium">
        {m.create_note_heading()}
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
        {submissionError !== undefined ? <FailureAlert error={submissionError} /> : null}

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
            const count = codePointLength(field.state.value);
            return (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor={titleId}>{m.create_note_title_label()}</Label>
                  <span
                    className={
                      count > TITLE_MAX_CODE_POINTS
                        ? 'text-destructive text-xs tabular-nums'
                        : 'text-muted-foreground text-xs tabular-nums'
                    }
                  >
                    {m.create_note_char_count({
                      count: formatNumber(count),
                      max: formatNumber(TITLE_MAX_CODE_POINTS),
                    })}
                  </span>
                </div>
                <Input
                  id={titleId}
                  name={field.name}
                  value={field.state.value}
                  placeholder={m.create_note_title_placeholder()}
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
                  <Label htmlFor={bodyId}>{m.create_note_body_label()}</Label>
                  <span
                    className={
                      count > BODY_MAX_CODE_POINTS
                        ? 'text-destructive text-xs tabular-nums'
                        : 'text-muted-foreground text-xs tabular-nums'
                    }
                  >
                    {m.create_note_char_count({
                      count: formatNumber(count),
                      max: formatNumber(BODY_MAX_CODE_POINTS),
                    })}
                  </span>
                </div>
                <Textarea
                  id={bodyId}
                  name={field.name}
                  value={value}
                  placeholder={m.create_note_body_placeholder()}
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

        {renderAttachments !== undefined
          ? renderAttachments({ saveNoteFirst, isSavingNote: isSaving })
          : null}

        <form.Subscribe selector={(state) => state.values}>
          {(values) => {
            const hasDraft = values.title !== '' || (values.body ?? '') !== '';
            return (
              <div className="flex items-center justify-end gap-2">
                {hasDraft ? (
                  <Button type="button" variant="ghost" disabled={isSaving} onClick={handleDiscard}>
                    {m.create_note_discard_draft()}
                  </Button>
                ) : null}
                <Button type="submit" disabled={isSaving}>
                  {isSaving ? m.create_note_saving() : m.create_note_submit()}
                </Button>
              </div>
            );
          }}
        </form.Subscribe>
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
        {requestId ? <p className="text-xs">{m.create_note_request_id({ requestId })}</p> : null}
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
