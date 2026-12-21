import type { NoteResponseDto } from '@c3/api-contract';
import { listNoteAttachmentsQueryKey } from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { type ApiFailure, apiFailure } from '@c3/web-data-access/errors';
import { m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Label } from '@c3/web-ui/label';
import { useQueryClient } from '@tanstack/react-query';
import { type ChangeEvent, useId, useRef, useState } from 'react';

import { ATTACHMENT_FILE_ACCEPT, MAX_ATTACHMENTS_PER_NOTE } from './attachment-constants';
import type { AttachmentValidationFailure } from './attachment-validation';
import type { UploadPhase } from './upload-attachment';

export interface NewNoteAttachmentPickerProps {
  /** Saves the new Note first and returns the persisted Note (or undefined if validation failed). */
  readonly saveNoteFirst: () => Promise<NoteResponseDto | undefined>;
  /** True while the parent form is saving the Note. */
  readonly isSavingNote: boolean;
  /** Called after the Note is saved and all selected Attachments are confirmed ready. */
  readonly onAttached?: (noteId: string) => void;
}

type PickerStatus =
  | { readonly kind: 'saving-note' }
  | {
      readonly kind: 'upload';
      readonly filename: string;
      readonly phase: UploadPhase;
      readonly percent: number;
    };

type PickerError =
  | { readonly kind: 'validation'; readonly failure: AttachmentValidationFailure }
  | { readonly kind: 'storage'; readonly filename: string }
  | { readonly kind: 'api'; readonly failure: ApiFailure | undefined };

/**
 * Attachment picker composed into the new-Note form by the route: validates files first,
 * saves the Note via `saveNoteFirst()`, then uploads and confirms each Attachment with progress.
 */
export function NewNoteAttachmentPicker({
  saveNoteFirst,
  isSavingNote,
  onAttached,
}: NewNoteAttachmentPickerProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [status, setStatus] = useState<PickerStatus | undefined>(undefined);
  const [error, setError] = useState<PickerError | undefined>(undefined);

  const busy = isSavingNote || status !== undefined;

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    if (inputRef.current !== null) {
      inputRef.current.value = '';
    }
    if (selected.length === 0) {
      return;
    }

    setError(undefined);
    // Load validation + upload helpers only when the Owner actually picks files, keeping `/notes/` lean.
    const [{ validateAttachmentSelection }, { StorageUploadError, uploadAttachment }] =
      await Promise.all([import('./attachment-validation'), import('./upload-attachment')]);

    const validation = validateAttachmentSelection(selected, 0);
    if (!validation.ok) {
      setError({ kind: 'validation', failure: validation.failure });
      return;
    }

    setStatus({ kind: 'saving-note' });
    let savedNote: NoteResponseDto | undefined;
    try {
      savedNote = await saveNoteFirst();
    } catch {
      setStatus(undefined);
      return;
    }

    if (savedNote === undefined) {
      setStatus(undefined);
      return;
    }

    try {
      for (const item of validation.files) {
        await uploadAttachment({
          client,
          noteId: savedNote.id,
          file: item.file,
          body: item.body,
          onProgress: ({ phase, percent }) => {
            setStatus({ kind: 'upload', filename: item.file.name, phase, percent });
          },
        });
      }
      await queryClient.invalidateQueries({
        queryKey: listNoteAttachmentsQueryKey({ client, path: { noteId: savedNote.id } }),
      });
      onAttached?.(savedNote.id);
    } catch (caught: unknown) {
      if (caught instanceof StorageUploadError) {
        setError({ kind: 'storage', filename: caught.filename });
      } else {
        setError({ kind: 'api', failure: apiFailure(caught) });
      }
    } finally {
      setStatus(undefined);
    }
  };

  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      {error !== undefined ? <PickerErrorAlert error={error} /> : null}
      <Label htmlFor={inputId}>{m.new_note_attachments_label()}</Label>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        multiple
        accept={ATTACHMENT_FILE_ACCEPT}
        disabled={busy}
        className="file:bg-secondary file:text-secondary-foreground hover:file:bg-secondary/80 text-sm file:mr-3 file:rounded-md file:border-0 file:px-3 file:py-1.5 file:text-sm file:font-medium disabled:opacity-50"
        onChange={(event) => {
          void handleFileChange(event);
        }}
      />
      <p className="text-muted-foreground text-xs">{m.new_note_attachments_hint()}</p>

      {status !== undefined ? (
        <output aria-live="polite" className="flex flex-col gap-1.5 rounded-md border p-3">
          {status.kind === 'saving-note' ? (
            <span className="text-sm">{m.new_note_attachments_saving_note()}</span>
          ) : (
            <>
              <span className="text-sm font-medium">
                {status.phase === 'uploading'
                  ? m.new_note_attachments_uploading({
                      filename: status.filename,
                      percent: status.percent,
                    })
                  : m.new_note_attachments_confirming({ filename: status.filename })}
              </span>
              <progress
                value={status.percent}
                max={100}
                aria-label={m.new_note_attachments_progress_label({ filename: status.filename })}
                className="h-2 w-full"
              />
            </>
          )}
        </output>
      ) : null}
    </div>
  );
}

function PickerErrorAlert({ error }: { readonly error: PickerError }) {
  if (error.kind === 'validation') {
    return (
      <Alert variant="destructive">
        <AlertTitle>{m.new_note_attachments_error_title()}</AlertTitle>
        <AlertDescription>
          <p>{validationMessage(error.failure)}</p>
        </AlertDescription>
      </Alert>
    );
  }
  if (error.kind === 'storage') {
    return (
      <Alert variant="destructive">
        <AlertTitle>{m.new_note_attachments_error_title()}</AlertTitle>
        <AlertDescription>
          <p>{m.new_note_attachments_error_upload_failed({ filename: error.filename })}</p>
        </AlertDescription>
      </Alert>
    );
  }

  const { description, showRequestId } = apiFailureMessage(error.failure);
  const requestId = showRequestId ? error.failure?.requestId : undefined;
  return (
    <Alert variant="destructive">
      <AlertTitle>{m.new_note_attachments_error_title()}</AlertTitle>
      <AlertDescription>
        <p>{description}</p>
        {requestId ? (
          <p className="text-xs">{m.new_note_attachments_request_id({ requestId })}</p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function validationMessage(failure: AttachmentValidationFailure): string {
  switch (failure.kind) {
    case 'too-many':
      return m.new_note_attachments_error_too_many({ max: MAX_ATTACHMENTS_PER_NOTE });
    case 'unsupported-type':
      return m.new_note_attachments_error_unsupported_type({ filename: failure.filename });
    case 'empty-file':
      return m.new_note_attachments_error_empty_file({ filename: failure.filename });
    case 'too-large':
      return m.new_note_attachments_error_too_large({ filename: failure.filename });
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}

function apiFailureMessage(failure: ApiFailure | undefined): {
  readonly description: string;
  readonly showRequestId: boolean;
} {
  switch (failure?.kind) {
    case 'invalid':
      return { description: m.new_note_attachments_error_invalid(), showRequestId: false };
    case 'conflict':
      return { description: m.new_note_attachments_error_conflict(), showRequestId: false };
    case 'not-found':
      return { description: m.new_note_attachments_error_not_found(), showRequestId: false };
    case 'unauthorized':
      return { description: m.new_note_attachments_error_unauthorized(), showRequestId: false };
    case 'forbidden':
      return { description: m.new_note_attachments_error_forbidden(), showRequestId: true };
    case 'rate-limited':
      return { description: m.new_note_attachments_error_rate_limited(), showRequestId: false };
    case 'server':
      return { description: m.new_note_attachments_error_server(), showRequestId: true };
    case 'network':
      return { description: m.new_note_attachments_error_network(), showRequestId: true };
    case 'precondition-required':
    case 'rejected':
    case undefined:
      return { description: m.new_note_attachments_error_unexpected(), showRequestId: true };
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}
