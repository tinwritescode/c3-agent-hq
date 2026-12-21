import {
  type AttachmentDownloadUrlResponseDto,
  type AttachmentListResponseDto,
  type AttachmentResponseDto,
  getNoteAttachmentDownloadUrl,
} from '@c3/api-contract';
import {
  deleteNoteAttachmentMutation,
  listNoteAttachmentsOptions,
  listNoteAttachmentsQueryKey,
} from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { type ApiFailure, apiFailure } from '@c3/web-data-access/errors';
import { useNoteEventListener } from '@c3/web-data-access/note-events';
import { getLocale, m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Button } from '@c3/web-ui/button';
import { Label } from '@c3/web-ui/label';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { type ChangeEvent, lazy, Suspense, useId, useRef, useState } from 'react';

import { ATTACHMENT_FILE_ACCEPT, MAX_ATTACHMENTS_PER_NOTE } from './attachment-constants';
import type { AttachmentValidationFailure } from './attachment-validation';
import type { UploadPhase } from './upload-attachment';

// Keep confirmation dialog code out of the initial /notes/$noteId read bundle until needed.
const RemoveAttachmentDialog = lazy(() => import('./remove-attachment-dialog'));

export interface NoteAttachmentsProps {
  readonly noteId: string;
}

interface ActiveUpload {
  readonly filename: string;
  readonly phase: UploadPhase;
  readonly percent: number;
}

type AttachmentError =
  | { readonly kind: 'validation'; readonly failure: AttachmentValidationFailure }
  | { readonly kind: 'storage'; readonly filename: string }
  | { readonly kind: 'api'; readonly failure: ApiFailure | undefined };

interface ActiveDownloadLink {
  readonly attachmentId: string;
  readonly data: AttachmentDownloadUrlResponseDto;
}

/**
 * Lists ready Attachments on a saved Note, lets the Owner upload files directly to object storage
 * via presigned URLs with live progress, and issues 5-minute private download links for viewing.
 */
export function NoteAttachments({ noteId }: NoteAttachmentsProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const headingId = useId();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const { data } = useSuspenseQuery(listNoteAttachmentsOptions({ client, path: { noteId } }));
  const attachments = data.items;
  const deleteAttachment = useMutation(deleteNoteAttachmentMutation({ client }));

  const [activeUpload, setActiveUpload] = useState<ActiveUpload | undefined>(undefined);
  const [error, setError] = useState<AttachmentError | undefined>(undefined);
  const [loadingLinkId, setLoadingLinkId] = useState<string | undefined>(undefined);
  const [activeLinks, setActiveLinks] = useState<Readonly<Record<string, ActiveDownloadLink>>>({});
  const [removingTarget, setRemovingTarget] = useState<AttachmentResponseDto | undefined>(
    undefined,
  );
  const [removeFailure, setRemoveFailure] = useState<ApiFailure | undefined>(undefined);

  useNoteEventListener((event) => {
    if (event.type === 'attachment.removed' && event.note_id === noteId) {
      setActiveLinks((prev) => {
        if (prev[event.attachment_id] === undefined) {
          return prev;
        }
        const next = { ...prev };
        delete next[event.attachment_id];
        return next;
      });
      setRemovingTarget((prev) => (prev?.id === event.attachment_id ? undefined : prev));
    }
  });

  const atLimit = attachments.length >= MAX_ATTACHMENTS_PER_NOTE;
  const isUploading = activeUpload !== undefined;

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    if (inputRef.current !== null) {
      inputRef.current.value = '';
    }
    if (selected.length === 0) {
      return;
    }

    setError(undefined);
    const [{ validateAttachmentSelection }, { StorageUploadError, uploadAttachment }] =
      await Promise.all([import('./attachment-validation'), import('./upload-attachment')]);

    const validation = validateAttachmentSelection(selected, attachments.length);
    if (!validation.ok) {
      setError({ kind: 'validation', failure: validation.failure });
      return;
    }

    try {
      for (const item of validation.files) {
        const ready = await uploadAttachment({
          client,
          noteId,
          file: item.file,
          body: item.body,
          onProgress: ({ phase, percent }) => {
            setActiveUpload({ filename: item.file.name, phase, percent });
          },
        });

        queryClient.setQueryData<AttachmentListResponseDto>(
          listNoteAttachmentsQueryKey({ client, path: { noteId } }),
          (old) =>
            old
              ? {
                  ...old,
                  items: old.items.some((existing) => existing.id === ready.id)
                    ? old.items
                    : [...old.items, ready],
                }
              : { items: [ready] },
        );
      }
      await queryClient.invalidateQueries({
        queryKey: listNoteAttachmentsQueryKey({ client, path: { noteId } }),
      });
    } catch (caught: unknown) {
      if (caught instanceof StorageUploadError) {
        setError({ kind: 'storage', filename: caught.filename });
      } else {
        setError({ kind: 'api', failure: apiFailure(caught) });
      }
    } finally {
      setActiveUpload(undefined);
    }
  };

  const handleRequestDownloadLink = async (attachment: AttachmentResponseDto) => {
    setError(undefined);
    setLoadingLinkId(attachment.id);
    try {
      const { data: signed } = await getNoteAttachmentDownloadUrl({
        client,
        path: { noteId, attachmentId: attachment.id },
        throwOnError: true,
      });
      setActiveLinks((prev) => ({
        ...prev,
        [attachment.id]: { attachmentId: attachment.id, data: signed },
      }));
    } catch (caught: unknown) {
      setError({ kind: 'api', failure: apiFailure(caught) });
    } finally {
      setLoadingLinkId(undefined);
    }
  };

  const handleClosePreview = (attachmentId: string) => {
    setActiveLinks((prev) => {
      const next = { ...prev };
      delete next[attachmentId];
      return next;
    });
  };

  const handleConfirmRemove = async () => {
    if (removingTarget === undefined || deleteAttachment.isPending) {
      return;
    }
    const targetId = removingTarget.id;
    setRemoveFailure(undefined);
    try {
      await deleteAttachment.mutateAsync({
        path: { noteId, attachmentId: targetId },
      });
    } catch (caught: unknown) {
      const failure = apiFailure(caught);
      // Treat 404 (already removed on another device) as successfully removed.
      if (failure?.kind !== 'not-found') {
        setRemoveFailure(failure);
        return;
      }
    }

    handleClosePreview(targetId);
    queryClient.setQueryData<AttachmentListResponseDto>(
      listNoteAttachmentsQueryKey({ client, path: { noteId } }),
      (old) =>
        old
          ? {
              ...old,
              items: old.items.filter((item) => item.id !== targetId),
            }
          : { items: [] },
    );
    setRemovingTarget(undefined);
    await queryClient.invalidateQueries({
      queryKey: listNoteAttachmentsQueryKey({ client, path: { noteId } }),
    });
  };

  const removeErrorInfo =
    removeFailure === undefined ? undefined : apiFailureMessage(removeFailure);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4 border-t pt-6">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          {m.note_attachments_heading()}
        </h2>
        <span className="text-muted-foreground text-xs tabular-nums">
          {m.note_attachments_count({
            count: attachments.length,
            max: MAX_ATTACHMENTS_PER_NOTE,
          })}
        </span>
      </div>

      {error !== undefined ? <AttachmentErrorAlert error={error} /> : null}

      <div className="flex flex-col gap-2">
        <Label htmlFor={inputId}>{m.note_attachments_input_label()}</Label>
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          multiple
          accept={ATTACHMENT_FILE_ACCEPT}
          disabled={atLimit || isUploading}
          className="file:bg-secondary file:text-secondary-foreground hover:file:bg-secondary/80 text-sm file:mr-3 file:rounded-md file:border-0 file:px-3 file:py-1.5 file:text-sm file:font-medium disabled:opacity-50"
          onChange={(event) => {
            void handleFileChange(event);
          }}
        />
        <p className="text-muted-foreground text-xs">
          {atLimit
            ? m.note_attachments_limit_reached({ max: MAX_ATTACHMENTS_PER_NOTE })
            : m.note_attachments_input_hint({ max: MAX_ATTACHMENTS_PER_NOTE })}
        </p>
      </div>

      {activeUpload !== undefined ? (
        <output aria-live="polite" className="flex flex-col gap-1.5 rounded-md border p-3">
          <span className="text-sm font-medium">
            {activeUpload.phase === 'uploading'
              ? m.note_attachments_uploading({
                  filename: activeUpload.filename,
                  percent: activeUpload.percent,
                })
              : m.note_attachments_confirming({ filename: activeUpload.filename })}
          </span>
          <progress
            value={activeUpload.percent}
            max={100}
            aria-label={m.note_attachments_progress_label({ filename: activeUpload.filename })}
            className="h-2 w-full"
          />
        </output>
      ) : null}

      {attachments.length === 0 ? (
        <p className="text-muted-foreground text-sm">{m.note_attachments_empty()}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {attachments.map((attachment) => {
            const link = activeLinks[attachment.id];
            const isLoading = loadingLinkId === attachment.id;
            return (
              <li key={attachment.id} className="flex flex-col gap-3 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{attachment.filename}</p>
                    <p className="text-muted-foreground text-xs">
                      {formatFileSize(attachment.size_bytes)} · {attachment.content_type}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isLoading || deleteAttachment.isPending}
                      onClick={() => {
                        void handleRequestDownloadLink(attachment);
                      }}
                    >
                      {isLoading
                        ? m.note_attachments_loading_link()
                        : link !== undefined
                          ? m.note_attachments_refresh_link()
                          : m.note_attachments_view()}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      aria-label={m.note_attachments_remove_label({
                        filename: attachment.filename,
                      })}
                      disabled={deleteAttachment.isPending}
                      onClick={() => {
                        setRemoveFailure(undefined);
                        setRemovingTarget(attachment);
                      }}
                    >
                      {m.note_attachments_remove()}
                    </Button>
                  </div>
                </div>

                {link !== undefined ? (
                  <div className="bg-muted/40 flex flex-col gap-3 rounded-md border p-3">
                    {attachment.content_type.startsWith('image/') ? (
                      <img
                        src={link.data.url}
                        alt={attachment.filename}
                        className="max-h-72 max-w-full rounded object-contain"
                      />
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <a
                        href={link.data.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary font-medium underline underline-offset-4"
                      >
                        {m.note_attachments_open_link({ filename: attachment.filename })}
                      </a>
                      <div className="flex items-center gap-3">
                        <span className="text-muted-foreground">
                          {m.note_attachments_expires_note()}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => handleClosePreview(attachment.id)}
                        >
                          {m.note_attachments_close_preview()}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {removingTarget !== undefined ? (
        <Suspense fallback={null}>
          <RemoveAttachmentDialog
            open={removingTarget !== undefined}
            filename={removingTarget.filename}
            isRemoving={deleteAttachment.isPending}
            errorMessage={removeErrorInfo?.description}
            requestId={removeErrorInfo?.showRequestId ? removeFailure?.requestId : undefined}
            onConfirm={() => {
              void handleConfirmRemove();
            }}
            onCancel={() => {
              setRemoveFailure(undefined);
              setRemovingTarget(undefined);
            }}
          />
        </Suspense>
      ) : null}
    </section>
  );
}

function AttachmentErrorAlert({ error }: { readonly error: AttachmentError }) {
  if (error.kind === 'validation') {
    return (
      <Alert variant="destructive">
        <AlertTitle>{m.note_attachments_error_title()}</AlertTitle>
        <AlertDescription>
          <p>{validationMessage(error.failure)}</p>
        </AlertDescription>
      </Alert>
    );
  }
  if (error.kind === 'storage') {
    return (
      <Alert variant="destructive">
        <AlertTitle>{m.note_attachments_error_title()}</AlertTitle>
        <AlertDescription>
          <p>{m.note_attachments_error_upload_failed({ filename: error.filename })}</p>
        </AlertDescription>
      </Alert>
    );
  }

  const { description, showRequestId } = apiFailureMessage(error.failure);
  const requestId = showRequestId ? error.failure?.requestId : undefined;
  return (
    <Alert variant="destructive">
      <AlertTitle>{m.note_attachments_error_title()}</AlertTitle>
      <AlertDescription>
        <p>{description}</p>
        {requestId ? (
          <p className="text-xs">{m.note_attachments_request_id({ requestId })}</p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function validationMessage(failure: AttachmentValidationFailure): string {
  switch (failure.kind) {
    case 'too-many':
      return m.note_attachments_error_too_many({ max: MAX_ATTACHMENTS_PER_NOTE });
    case 'unsupported-type':
      return m.note_attachments_error_unsupported_type({ filename: failure.filename });
    case 'empty-file':
      return m.note_attachments_error_empty_file({ filename: failure.filename });
    case 'too-large':
      return m.note_attachments_error_too_large({ filename: failure.filename });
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
      return { description: m.note_attachments_error_invalid(), showRequestId: false };
    case 'conflict':
      return { description: m.note_attachments_error_conflict(), showRequestId: false };
    case 'not-found':
      return { description: m.note_attachments_error_not_found(), showRequestId: false };
    case 'unauthorized':
      return { description: m.note_attachments_error_unauthorized(), showRequestId: false };
    case 'forbidden':
      return { description: m.note_attachments_error_forbidden(), showRequestId: true };
    case 'rate-limited':
      return { description: m.note_attachments_error_rate_limited(), showRequestId: false };
    case 'server':
      return { description: m.note_attachments_error_server(), showRequestId: true };
    case 'network':
      return { description: m.note_attachments_error_network(), showRequestId: true };
    case 'precondition-required':
    case 'rejected':
    case undefined:
      return { description: m.note_attachments_error_unexpected(), showRequestId: true };
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}

function formatFileSize(bytes: number): string {
  const formatter = new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 1 });
  if (bytes < 1024) {
    return m.note_attachments_size_bytes({ size: formatter.format(bytes) });
  }
  if (bytes < 1024 * 1024) {
    return m.note_attachments_size_kb({ size: formatter.format(bytes / 1024) });
  }
  return m.note_attachments_size_mb({ size: formatter.format(bytes / (1024 * 1024)) });
}
