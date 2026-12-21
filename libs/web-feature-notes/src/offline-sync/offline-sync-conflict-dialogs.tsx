import type { NoteResponseDto } from '@c3/api-contract';
import { getNoteOptions, getNoteQueryKey, listNotesQueryKey } from '@c3/api-contract/react-query';
import { zCreateNoteBody, zUpdateNoteBody } from '@c3/api-contract/zod';
import { useApiClient } from '@c3/web-data-access/api-client';
import { type ApiFailure, apiFailure } from '@c3/web-data-access/errors';
import {
  clearOfflineNoteResolution,
  createTemporaryNoteId,
  type OfflineNoteResolution,
  removeNoteFromList,
  setPreservedOfflineDraft,
} from '@c3/web-data-access/offline-mutations';
import { m } from '@c3/web-i18n';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { useCreateNote } from '../create-note/use-create-note';
import type { NoteListCache } from '../note-cache';
import { DeletedNoteDialog } from '../note-detail/deleted-note-dialog';
import { EditConflictDialog } from '../note-detail/edit-conflict-dialog';
import { clearEditNoteDraft, saveEditNoteDraft } from '../note-detail/edit-note-draft';
import { useUpdateNote } from '../note-detail/use-update-note';

export interface OfflineSyncConflictDialogsProps {
  readonly resolution: OfflineNoteResolution;
  readonly onOpenNote?: ((noteId: string) => void | Promise<void>) | undefined;
}

/**
 * Lazy-loaded Edit Conflict / Deleted Elsewhere dialogs shown when a queued offline edit fails on
 * reconnect while the Owner is away from that Note's detail page.
 */
export default function OfflineSyncConflictDialogs({
  resolution,
  onOpenNote,
}: OfflineSyncConflictDialogsProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const updateNote = useUpdateNote();
  const createNote = useCreateNote();

  const [isLoadingNewest, setIsLoadingNewest] = useState(false);
  const [isOverwriting, setIsOverwriting] = useState(false);
  const [saveAsNewFailure, setSaveAsNewFailure] = useState<ApiFailure | undefined>(undefined);
  const saveAsNewKeyRef = useRef<string | undefined>(undefined);

  const handleLoadNewest = async (): Promise<void> => {
    if (isLoadingNewest) {
      return;
    }
    setIsLoadingNewest(true);
    try {
      // Bypass query staleTime because the 412 Edit Conflict proved our cached Version is stale.
      await queryClient.query({
        ...getNoteOptions({ client, path: { id: resolution.noteId } }),
        staleTime: 0,
      });
      clearEditNoteDraft(resolution.noteId);
      setPreservedOfflineDraft(queryClient, resolution.noteId, {
        title: resolution.title,
        body: resolution.body,
        fromVersion: resolution.baseVersion,
      });
      clearOfflineNoteResolution(queryClient, resolution.noteId);
      await onOpenNote?.(resolution.noteId);
    } catch (error: unknown) {
      if (apiFailure(error)?.kind === 'not-found') {
        clearOfflineNoteResolution(queryClient, resolution.noteId);
      }
    } finally {
      setIsLoadingNewest(false);
    }
  };

  const handleConfirmOverwrite = async (): Promise<void> => {
    if (isOverwriting) {
      return;
    }
    setIsOverwriting(true);
    try {
      const parsed = zUpdateNoteBody.parse({ title: resolution.title, body: resolution.body });
      await updateNote.mutateAsync({
        id: resolution.noteId,
        title: parsed.title ?? resolution.title,
        body: parsed.body ?? resolution.body,
        baseVersion: resolution.baseVersion,
        ifMatch: '*',
        queuedOffline: false,
      });
      clearEditNoteDraft(resolution.noteId);
      clearOfflineNoteResolution(queryClient, resolution.noteId);
    } finally {
      setIsOverwriting(false);
    }
  };

  const handleSaveAsNew = async (): Promise<void> => {
    if (createNote.isPending && !createNote.isPaused) {
      return;
    }
    setSaveAsNewFailure(undefined);
    const idempotencyKey = saveAsNewKeyRef.current ?? crypto.randomUUID();
    saveAsNewKeyRef.current = idempotencyKey;

    try {
      const parsed = zCreateNoteBody.parse({ title: resolution.title, body: resolution.body });
      const created = await createNote.mutateAsync({
        tempId: createTemporaryNoteId(),
        title: parsed.title,
        body: parsed.body ?? '',
        idempotencyKey,
        createdAt: new Date().toISOString(),
        queuedOffline: false,
      });
      clearEditNoteDraft(resolution.noteId);
      clearOfflineNoteResolution(queryClient, resolution.noteId);
      const listKey = listNotesQueryKey({ client });
      queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
        removeNoteFromList(current, resolution.noteId),
      );
      queryClient.setQueryData<NoteResponseDto>(
        getNoteQueryKey({ client, path: { id: created.id } }),
        created,
      );
      await onOpenNote?.(created.id);
    } catch (error: unknown) {
      setSaveAsNewFailure(apiFailure(error));
    }
  };

  const handleDiscard = () => {
    clearEditNoteDraft(resolution.noteId);
    clearOfflineNoteResolution(queryClient, resolution.noteId);
    const listKey = listNotesQueryKey({ client });
    queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
      removeNoteFromList(current, resolution.noteId),
    );
    void queryClient.invalidateQueries({ queryKey: listKey });
  };

  const handleCancel = () => {
    saveEditNoteDraft(resolution.noteId, {
      title: resolution.title,
      body: resolution.body,
      baseVersion: resolution.baseVersion,
    });
    clearOfflineNoteResolution(queryClient, resolution.noteId);
  };

  if (resolution.kind === 'deleted-elsewhere') {
    const errorMessage =
      saveAsNewFailure === undefined ? undefined : m.note_detail_error_unexpected();
    return (
      <DeletedNoteDialog
        open
        isSavingAsNew={createNote.isPending && !createNote.isPaused}
        errorMessage={errorMessage}
        requestId={saveAsNewFailure?.requestId}
        onSaveAsNew={() => {
          void handleSaveAsNew();
        }}
        onDiscard={handleDiscard}
        onCancel={handleCancel}
      />
    );
  }

  return (
    <EditConflictDialog
      key={`${resolution.noteId}-${resolution.baseVersion}`}
      open
      baseVersion={resolution.baseVersion}
      isLoadingNewest={isLoadingNewest}
      isOverwriting={isOverwriting}
      onLoadNewest={() => {
        void handleLoadNewest();
      }}
      onConfirmOverwrite={() => {
        void handleConfirmOverwrite();
      }}
      onCancel={handleCancel}
    />
  );
}
