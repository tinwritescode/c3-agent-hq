import type { NoteResponseDto } from '@c3/api-contract';
import {
  getNoteOptions,
  getNoteQueryKey,
  listNoteAttachmentsQueryKey,
} from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { ApiError, type ApiFailure, apiFailure } from '@c3/web-data-access/errors';
import { useNoteEventListener } from '@c3/web-data-access/note-events';
import {
  claimOfflineNoteView,
  clearOfflineNoteResolution,
  consumePreservedOfflineDraft,
  DELETE_NOTE_MUTATION_KEY,
  isTemporaryNoteId,
  type PreservedOfflineDraft,
  useOfflineNoteResolution,
  usePendingOfflineUpdateIds,
  useSyncedNoteId,
} from '@c3/web-data-access/offline-sync';
import { getLocale, m } from '@c3/web-i18n';
import { Alert, AlertDescription, AlertTitle } from '@c3/web-ui/alert';
import { Badge } from '@c3/web-ui/badge';
import { Button } from '@c3/web-ui/button';
import { PencilIcon, TrashIcon } from '@c3/web-ui/icon';
import { Skeleton } from '@c3/web-ui/skeleton';
import { onlineManager, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import {
  clearEditNoteDraft,
  migrateEditNoteDraft,
  useStoredEditNoteDraft,
} from './edit-note-draft';
import { useDeleteNote } from './use-delete-note';

// Keep form and dialog code out of the initial /notes/$noteId read bundle until needed.
const NoteEditor = lazy(() => import('./note-editor'));
const DeleteNoteDialog = lazy(() => import('./delete-note-dialog'));

export interface NoteDetailProps {
  readonly noteId: string;
  /** Called after the Note is deleted or its 404 Draft is discarded. */
  readonly onDeleted?: () => void | Promise<void>;
  /** Called after a 404 Draft is saved as a brand-new Note. */
  readonly onSavedAsNewNote?: (created: NoteResponseDto) => void | Promise<void>;
  /** Called when an Unsynced Note receives its real API UUID so the route URL updates in place. */
  readonly onSyncedNoteId?: (realId: string) => void | Promise<void>;
}

/**
 * Displays a single Note with lazy-loaded editing (`If-Match` optimistic locking, Edit Conflict
 * resolution, deleted-elsewhere Draft recovery), offline mutation queueing, and confirmed deletion.
 */
export function NoteDetail({
  noteId,
  onDeleted,
  onSavedAsNewNote,
  onSyncedNoteId,
}: NoteDetailProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const locale = getLocale();
  const isUnsynced = isTemporaryNoteId(noteId);

  const noteQueryOptions = getNoteOptions({ client, path: { id: noteId } });
  const { data: note } = useSuspenseQuery(
    isUnsynced
      ? {
          ...noteQueryOptions,
          // Unsynced Notes exist only in local cache until their queued create succeeds.
          staleTime: Number.POSITIVE_INFINITY,
          refetchOnMount: false,
          refetchOnReconnect: false,
          refetchOnWindowFocus: false,
          retry: false,
          queryFn: () => {
            const cached = queryClient.getQueryData<NoteResponseDto>(noteQueryOptions.queryKey);
            if (cached !== undefined) {
              return cached;
            }
            throw new ApiError({ kind: 'not-found', requestId: '' });
          },
        }
      : noteQueryOptions,
  );

  const deleteNote = useDeleteNote();
  const isDeleting = deleteNote.isPending && !deleteNote.isPaused;
  const storedDraft = useStoredEditNoteDraft(noteId);
  const syncedNoteId = useSyncedNoteId(noteId);
  const pendingResolution = useOfflineNoteResolution(noteId);
  const pendingUpdateIds = usePendingOfflineUpdateIds();
  const hasPendingUpdate = !isUnsynced && pendingUpdateIds.has(noteId);

  const [handedOffDraft, setHandedOffDraft] = useState<PreservedOfflineDraft | undefined>(() =>
    consumePreservedOfflineDraft(queryClient, noteId),
  );
  const [editModeOverride, setEditModeOverride] = useState<boolean | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<ApiFailure | undefined>(undefined);
  const [deletedRemotely, setDeletedRemotely] = useState(false);
  const deletedRemotelyRef = useRef(false);

  useEffect(() => {
    deletedRemotelyRef.current = deletedRemotely;
  }, [deletedRemotely]);

  useNoteEventListener((event) => {
    if (event.type === 'note.deleted' && event.note_id === noteId) {
      setDeletedRemotely(true);
    }
  });

  useEffect(
    () => () => {
      if (deletedRemotelyRef.current) {
        queryClient.removeQueries({
          queryKey: getNoteQueryKey({ client, path: { id: noteId } }),
        });
      }
    },
    [client, noteId, queryClient],
  );

  useEffect(() => claimOfflineNoteView(queryClient, noteId), [queryClient, noteId]);

  useEffect(() => {
    if (syncedNoteId === undefined || onSyncedNoteId === undefined) {
      return;
    }
    migrateEditNoteDraft(noteId, syncedNoteId);
    void (async () => {
      await onSyncedNoteId(syncedNoteId);
      queryClient.removeQueries({ queryKey: getNoteQueryKey({ client, path: { id: noteId } }) });
    })();
  }, [client, noteId, onSyncedNoteId, queryClient, syncedNoteId]);

  const isEditing =
    pendingResolution !== undefined ||
    handedOffDraft !== undefined ||
    (editModeOverride ?? storedDraft !== undefined);

  const handleConfirmDelete = async (): Promise<void> => {
    if (isDeleting) {
      return;
    }
    setDeleteFailure(undefined);

    if (isUnsynced) {
      const { cancelPendingCreate } = await import('@c3/web-data-access/offline-mutations');
      cancelPendingCreate(queryClient, client, noteId);
      clearEditNoteDraft(noteId);
      setDeleteDialogOpen(false);
      setEditModeOverride(false);
      await onDeleted?.();
      return;
    }

    if (queryClient.getMutationDefaults(DELETE_NOTE_MUTATION_KEY).mutationFn === undefined) {
      const { registerOfflineNoteMutations } =
        await import('@c3/web-data-access/offline-mutations');
      registerOfflineNoteMutations(queryClient, client);
    }

    if (!onlineManager.isOnline()) {
      const { cancelPendingUpdatesForNote } = await import('@c3/web-data-access/offline-mutations');
      cancelPendingUpdatesForNote(queryClient, noteId);
      deleteNote.mutate({ id: noteId, queuedOffline: true });
      deleteNote.reset();
      clearEditNoteDraft(noteId);
      clearOfflineNoteResolution(queryClient, noteId);
      setDeleteDialogOpen(false);
      setEditModeOverride(false);
      await onDeleted?.();
      if (onDeleted !== undefined) {
        queryClient.removeQueries({ queryKey: getNoteQueryKey({ client, path: { id: noteId } }) });
      }
      return;
    }

    try {
      await deleteNote.mutateAsync({ id: noteId, queuedOffline: false });
    } catch (error: unknown) {
      const failure = apiFailure(error);
      if (failure?.kind !== 'not-found') {
        setDeleteFailure(failure);
        return;
      }
    }
    clearEditNoteDraft(noteId);
    clearOfflineNoteResolution(queryClient, noteId);
    setDeleteDialogOpen(false);
    setEditModeOverride(false);
    await onDeleted?.();
    if (onDeleted !== undefined) {
      queryClient.removeQueries({ queryKey: getNoteQueryKey({ client, path: { id: noteId } }) });
      queryClient.removeQueries({
        queryKey: listNoteAttachmentsQueryKey({ client, path: { noteId } }),
      });
    }
  };

  const dateFormatter = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const updatedText = formatTimestamp(note.updated_at, dateFormatter);
  const createdText = formatTimestamp(note.created_at, dateFormatter);

  const deleteErrorInfo =
    deleteFailure === undefined ? undefined : deleteFailureMessage(deleteFailure);

  return (
    <article className="flex min-w-0 flex-col gap-6">
      <header className="flex flex-col gap-4 border-b pb-6">
        <h1
          className={
            isEditing
              ? 'text-muted-foreground text-sm font-medium wrap-anywhere'
              : 'text-3xl leading-tight font-semibold tracking-tight wrap-anywhere sm:text-4xl'
          }
        >
          {note.title}
        </h1>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-2 font-mono text-xs">
            <Badge variant="outline">{m.note_detail_version({ version: note.version })}</Badge>
            {isUnsynced ? (
              <Badge variant="warning" dot className="font-sans">
                {m.note_detail_unsynced_label()}
              </Badge>
            ) : hasPendingUpdate ? (
              <Badge variant="warning" dot className="font-sans">
                {m.note_detail_pending_sync_label()}
              </Badge>
            ) : null}
            {updatedText ? (
              <time dateTime={note.updated_at} suppressHydrationWarning>
                {m.note_detail_updated({ date: updatedText })}
              </time>
            ) : null}
            {createdText && note.created_at !== note.updated_at ? (
              <time dateTime={note.created_at} suppressHydrationWarning>
                {m.note_detail_created({ date: createdText })}
              </time>
            ) : null}
          </div>
          {!deletedRemotely || isEditing ? (
            <div className="flex shrink-0 items-center gap-2">
              {!isEditing ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEditModeOverride(true);
                  }}
                >
                  <PencilIcon />
                  {m.note_detail_edit_button()}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="destructive-quiet"
                size="sm"
                disabled={isDeleting}
                onClick={() => {
                  setDeleteFailure(undefined);
                  setDeleteDialogOpen(true);
                }}
              >
                <TrashIcon />
                {m.note_detail_delete_button()}
              </Button>
            </div>
          ) : null}
        </div>
      </header>

      {deletedRemotely && !isEditing ? (
        <Alert variant="destructive">
          <AlertTitle>{m.note_detail_deleted_remotely_title()}</AlertTitle>
          <AlertDescription>{m.note_detail_deleted_remotely_description()}</AlertDescription>
        </Alert>
      ) : null}

      {isEditing ? (
        <Suspense fallback={<NoteEditorPending />}>
          <NoteEditor
            note={note}
            initialDraft={storedDraft}
            pendingResolution={pendingResolution}
            initialPreservedDraft={handedOffDraft}
            onClearResolution={(options) => {
              clearOfflineNoteResolution(queryClient, noteId);
              setHandedOffDraft(undefined);
              if (options?.keepEditing === true) {
                setEditModeOverride(true);
              }
            }}
            onFinishEditing={() => {
              setHandedOffDraft(undefined);
              setEditModeOverride(false);
            }}
            onDeleted={onDeleted}
            onSavedAsNewNote={onSavedAsNewNote}
          />
        </Suspense>
      ) : note.body ? (
        <div className="max-w-[68ch] text-base/7 wrap-anywhere whitespace-pre-wrap">
          {note.body}
        </div>
      ) : (
        <p className="text-muted-foreground text-base">{m.note_detail_empty_body()}</p>
      )}

      {deleteDialogOpen ? (
        <Suspense fallback={null}>
          <DeleteNoteDialog
            open={deleteDialogOpen}
            noteTitle={note.title}
            isDeleting={isDeleting}
            errorMessage={deleteErrorInfo?.description}
            requestId={deleteErrorInfo?.showRequestId ? deleteFailure?.requestId : undefined}
            onConfirm={() => {
              void handleConfirmDelete();
            }}
            onCancel={() => {
              setDeleteFailure(undefined);
              setDeleteDialogOpen(false);
            }}
          />
        </Suspense>
      ) : null}
    </article>
  );
}

function NoteEditorPending() {
  return (
    <div className="bg-card flex min-h-112 flex-col gap-5 rounded-2xl border p-5">
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

function deleteFailureMessage(failure: ApiFailure): {
  readonly description: string;
  readonly showRequestId: boolean;
} {
  switch (failure.kind) {
    case 'server':
      return { description: m.note_detail_delete_error_server(), showRequestId: true };
    case 'network':
      return { description: m.note_detail_delete_error_network(), showRequestId: true };
    case 'rate-limited':
      return { description: m.note_detail_delete_error_rate_limited(), showRequestId: false };
    case 'unauthorized':
      return { description: m.note_detail_delete_error_unauthorized(), showRequestId: false };
    case 'forbidden':
      return { description: m.note_detail_delete_error_forbidden(), showRequestId: true };
    case 'not-found':
    case 'conflict':
    case 'invalid':
    case 'precondition-required':
    case 'rejected':
      return { description: m.note_detail_delete_error_unexpected(), showRequestId: true };
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}

function formatTimestamp(iso: string, formatter: Intl.DateTimeFormat): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : formatter.format(date);
}
