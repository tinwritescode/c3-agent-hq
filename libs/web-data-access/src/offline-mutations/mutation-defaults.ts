import { createNote, deleteNote, type NoteResponseDto, updateNote } from '@c3/api-contract';
import { getNoteQueryKey, listNotesQueryKey } from '@c3/api-contract/react-query';
import {
  type Mutation,
  onlineManager,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';

import type { ApiClient } from '../api-client';
import { apiFailure } from '../errors';

import {
  type NoteListCache,
  prependNoteToList,
  removeNoteFromList,
  replaceOptimisticNoteInList,
  updateNoteInList,
} from './note-cache';
import {
  clearOfflineNoteResolution,
  clearOfflineSyncStore,
  enqueueOfflineNoteResolution,
  recordSyncedNoteId,
  setPendingOfflineUpdateIds,
} from './sync-store';
import {
  CREATE_NOTE_MUTATION_KEY,
  type CreateNoteMutationVariables,
  DELETE_NOTE_MUTATION_KEY,
  type DeleteNoteMutationVariables,
  OFFLINE_NOTE_MUTATION_SCOPE,
  UPDATE_NOTE_MUTATION_KEY,
  type UpdateNoteMutationVariables,
} from './types';

interface CreateMutationContext {
  readonly tempId: string;
  readonly previous?: readonly (readonly [QueryKey, NoteListCache | undefined])[];
}

interface UpdateMutationContext {
  readonly noteKey: QueryKey;
  readonly previousNote: NoteResponseDto | undefined;
  readonly previousLists?: readonly (readonly [QueryKey, NoteListCache | undefined])[];
}

interface DeleteMutationContext {
  readonly previousLists?: readonly (readonly [QueryKey, NoteListCache | undefined])[];
}

const registeredClients = new WeakSet<QueryClient>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCreateVariables(value: unknown): value is CreateNoteMutationVariables {
  return (
    isRecord(value) &&
    typeof value['tempId'] === 'string' &&
    typeof value['title'] === 'string' &&
    typeof value['body'] === 'string' &&
    typeof value['idempotencyKey'] === 'string' &&
    typeof value['createdAt'] === 'string'
  );
}

function isUpdateVariables(value: unknown): value is UpdateNoteMutationVariables {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['title'] === 'string' &&
    typeof value['body'] === 'string' &&
    typeof value['baseVersion'] === 'number' &&
    typeof value['ifMatch'] === 'string'
  );
}

function isNoteMutationKey(mutationKey: readonly unknown[] | undefined): boolean {
  if (mutationKey === undefined || mutationKey.length < 3) {
    return false;
  }
  return (
    mutationKey[0] === 'c3' &&
    mutationKey[1] === 'notes' &&
    (mutationKey[2] === 'create' || mutationKey[2] === 'update' || mutationKey[2] === 'delete')
  );
}

function countPendingNoteMutations(queryClient: QueryClient): number {
  let count = 0;
  for (const mutation of queryClient.getMutationCache().getAll()) {
    if (
      mutation.state.status === 'pending' &&
      isNoteMutationKey(mutation.options.mutationKey) &&
      !isCancelledVariables(mutation.state.variables)
    ) {
      count += 1;
    }
  }
  return count;
}

function isCancelledVariables(value: unknown): boolean {
  return isRecord(value) && value['cancelled'] === true;
}

function findPendingCreateMutation(queryClient: QueryClient, tempId: string): Mutation | undefined {
  for (const mutation of queryClient.getMutationCache().findAll({
    mutationKey: CREATE_NOTE_MUTATION_KEY,
    exact: true,
  })) {
    if (
      mutation.state.status === 'pending' &&
      isCreateVariables(mutation.state.variables) &&
      mutation.state.variables.tempId === tempId
    ) {
      return mutation;
    }
  }
  return undefined;
}

function findPendingUpdateMutation(queryClient: QueryClient, noteId: string): Mutation | undefined {
  for (const mutation of queryClient.getMutationCache().findAll({
    mutationKey: UPDATE_NOTE_MUTATION_KEY,
    exact: true,
  })) {
    if (
      mutation.state.status === 'pending' &&
      isUpdateVariables(mutation.state.variables) &&
      mutation.state.variables.id === noteId &&
      mutation.state.variables.cancelled !== true
    ) {
      return mutation;
    }
  }
  return undefined;
}

function resolveLatestCreateVariables(
  queryClient: QueryClient,
  fallback: CreateNoteMutationVariables,
): CreateNoteMutationVariables {
  const live = findPendingCreateMutation(queryClient, fallback.tempId);
  if (live !== undefined && isCreateVariables(live.state.variables)) {
    return live.state.variables;
  }
  return fallback;
}

function resolveLatestUpdateVariables(
  queryClient: QueryClient,
  fallback: UpdateNoteMutationVariables,
): UpdateNoteMutationVariables {
  const live = findPendingUpdateMutation(queryClient, fallback.id);
  if (live !== undefined && isUpdateVariables(live.state.variables)) {
    return live.state.variables;
  }
  return fallback;
}

function shouldRetryOfflineMutation(_failureCount: number, error: unknown): boolean {
  // Only pause and retry when the browser actually dropped offline mid-request; online errors
  // fail immediately so optimistic UI rolls back and tells the Owner right away.
  return !onlineManager.isOnline() && apiFailure(error)?.kind === 'network';
}

function makePlaceholderNote(variables: CreateNoteMutationVariables): NoteResponseDto {
  return {
    id: variables.tempId,
    owner_id: '',
    title: variables.title.trim(),
    body: variables.body.trim(),
    version: 1,
    created_at: variables.createdAt,
    updated_at: variables.createdAt,
  };
}

function syncPendingUpdateIds(queryClient: QueryClient): void {
  const ids = new Set<string>();
  for (const mutation of queryClient.getMutationCache().findAll({
    mutationKey: UPDATE_NOTE_MUTATION_KEY,
    exact: true,
  })) {
    if (
      mutation.state.status === 'pending' &&
      mutation.state.isPaused &&
      isUpdateVariables(mutation.state.variables) &&
      mutation.state.variables.cancelled !== true
    ) {
      ids.add(mutation.state.variables.id);
    }
  }
  setPendingOfflineUpdateIds(queryClient, ids);
}

/**
 * Registers TanStack Query mutation defaults for offline-capable Note create, edit and delete
 * operations on `queryClient`. Shared by online tabs, offline-shell reloads and tests so paused
 * mutations restored from IndexedDB resume in FIFO order with the exact same handlers.
 */
export function registerOfflineNoteMutations(queryClient: QueryClient, client: ApiClient): void {
  if (registeredClients.has(queryClient)) {
    return;
  }
  registeredClients.add(queryClient);

  syncPendingUpdateIds(queryClient);
  queryClient.getMutationCache().subscribe((event) => {
    if (
      event.type === 'removed' &&
      queryClient.getQueryCache().getAll().length === 0 &&
      queryClient.getMutationCache().getAll().length === 0
    ) {
      clearOfflineSyncStore(queryClient);
      return;
    }
    if (event.type === 'added' || event.type === 'removed' || event.type === 'updated') {
      syncPendingUpdateIds(queryClient);
    }
  });

  queryClient.setMutationDefaults<
    NoteResponseDto,
    Error,
    CreateNoteMutationVariables,
    CreateMutationContext
  >(CREATE_NOTE_MUTATION_KEY, {
    scope: OFFLINE_NOTE_MUTATION_SCOPE,
    gcTime: Number.POSITIVE_INFINITY,
    retry: shouldRetryOfflineMutation,
    mutationFn: async (variables) => {
      const latest = resolveLatestCreateVariables(queryClient, variables);
      if (latest.cancelled === true) {
        return makePlaceholderNote(latest);
      }
      const { data } = await createNote({
        client,
        body: { title: latest.title, body: latest.body },
        headers: { 'Idempotency-Key': latest.idempotencyKey },
        throwOnError: true,
      });
      return data;
    },
    onMutate: async (variables): Promise<CreateMutationContext> => {
      const listKey = listNotesQueryKey({ client });
      const noteKey = getNoteQueryKey({ client, path: { id: variables.tempId } });
      await queryClient.cancelQueries({ queryKey: listKey });

      const previous =
        variables.queuedOffline === true
          ? undefined
          : queryClient.getQueriesData<NoteListCache>({ queryKey: listKey });

      const placeholder = makePlaceholderNote(variables);
      queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
        prependNoteToList(current, placeholder),
      );
      queryClient.setQueryData<NoteResponseDto>(noteKey, placeholder);

      return previous === undefined
        ? { tempId: variables.tempId }
        : { tempId: variables.tempId, previous };
    },
    onError: (_error, variables, context) => {
      const listKey = listNotesQueryKey({ client });
      const tempId = context?.tempId ?? variables.tempId;
      queryClient.removeQueries({ queryKey: getNoteQueryKey({ client, path: { id: tempId } }) });

      if (context?.previous !== undefined) {
        for (const [queryKey, data] of context.previous) {
          queryClient.setQueryData(queryKey, data);
        }
        return;
      }

      queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
        removeNoteFromList(current, tempId),
      );
      if (countPendingNoteMutations(queryClient) <= 1) {
        void queryClient.invalidateQueries({ queryKey: listKey });
      }
    },
    onSuccess: (created, variables, context) => {
      const latest = resolveLatestCreateVariables(queryClient, variables);
      if (latest.cancelled === true) {
        return;
      }
      const tempId = context?.tempId ?? latest.tempId;
      const listKey = listNotesQueryKey({ client });
      const realNoteKey = getNoteQueryKey({ client, path: { id: created.id } });
      const tempNoteKey = getNoteQueryKey({ client, path: { id: tempId } });

      queryClient.setQueryData<NoteResponseDto>(realNoteKey, created);
      if (queryClient.getQueryData(tempNoteKey) !== undefined) {
        queryClient.setQueryData<NoteResponseDto>(tempNoteKey, { ...created, id: tempId });
      }
      queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
        replaceOptimisticNoteInList(current, tempId, created),
      );

      recordSyncedNoteId(queryClient, tempId, created.id);

      if (countPendingNoteMutations(queryClient) <= 1) {
        void queryClient.invalidateQueries({ queryKey: listKey });
      }
    },
  });

  queryClient.setMutationDefaults<
    NoteResponseDto,
    Error,
    UpdateNoteMutationVariables,
    UpdateMutationContext
  >(UPDATE_NOTE_MUTATION_KEY, {
    scope: OFFLINE_NOTE_MUTATION_SCOPE,
    gcTime: Number.POSITIVE_INFINITY,
    retry: shouldRetryOfflineMutation,
    mutationFn: async (variables) => {
      const latest = resolveLatestUpdateVariables(queryClient, variables);
      if (latest.cancelled === true) {
        const cached = queryClient.getQueryData<NoteResponseDto>(
          getNoteQueryKey({ client, path: { id: latest.id } }),
        );
        if (cached !== undefined) {
          return cached;
        }
        const now = new Date().toISOString();
        return {
          id: latest.id,
          owner_id: '',
          title: latest.title,
          body: latest.body,
          version: latest.baseVersion,
          created_at: now,
          updated_at: now,
        };
      }
      const { data } = await updateNote({
        client,
        path: { id: latest.id },
        body: { title: latest.title, body: latest.body },
        headers: { 'If-Match': latest.ifMatch },
        throwOnError: true,
      });
      return data;
    },
    onMutate: async (variables): Promise<UpdateMutationContext> => {
      const noteKey = getNoteQueryKey({ client, path: { id: variables.id } });
      const listKey = listNotesQueryKey({ client });

      await Promise.all([
        queryClient.cancelQueries({ queryKey: noteKey }),
        queryClient.cancelQueries({ queryKey: listKey }),
      ]);

      const previousNote = queryClient.getQueryData<NoteResponseDto>(noteKey);
      const previousLists =
        variables.queuedOffline === true
          ? undefined
          : queryClient.getQueriesData<NoteListCache>({ queryKey: listKey });

      if (previousNote !== undefined) {
        const optimisticNote: NoteResponseDto = {
          ...previousNote,
          title: variables.title.trim(),
          body: variables.body.trim(),
        };
        queryClient.setQueryData<NoteResponseDto>(noteKey, optimisticNote);
        queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
          updateNoteInList(current, optimisticNote),
        );
      }

      return previousLists === undefined
        ? { noteKey, previousNote }
        : { noteKey, previousNote, previousLists };
    },
    onError: (error, variables, context) => {
      const latest = resolveLatestUpdateVariables(queryClient, variables);
      const noteKey = getNoteQueryKey({ client, path: { id: latest.id } });
      const listKey = listNotesQueryKey({ client });

      if (latest.queuedOffline !== true) {
        if (context !== undefined) {
          queryClient.setQueryData(context.noteKey, context.previousNote);
          for (const [queryKey, data] of context.previousLists ?? []) {
            queryClient.setQueryData(queryKey, data);
          }
        }
        return;
      }

      const previousNote = context?.previousNote;
      if (previousNote !== undefined) {
        queryClient.setQueryData<NoteResponseDto>(noteKey, previousNote);
        queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
          updateNoteInList(current, previousNote),
        );
      }

      const failure = apiFailure(error);
      if (failure?.kind === 'conflict') {
        enqueueOfflineNoteResolution(queryClient, {
          kind: 'conflict',
          noteId: latest.id,
          title: latest.title,
          body: latest.body,
          baseVersion: latest.baseVersion,
        });
      } else if (failure?.kind === 'not-found') {
        queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
          removeNoteFromList(current, latest.id),
        );
        enqueueOfflineNoteResolution(queryClient, {
          kind: 'deleted-elsewhere',
          noteId: latest.id,
          title: latest.title,
          body: latest.body,
          baseVersion: latest.baseVersion,
        });
      }

      if (countPendingNoteMutations(queryClient) <= 1) {
        void queryClient.invalidateQueries({ queryKey: listKey });
      }
    },
    onSuccess: (updated, variables) => {
      const latest = resolveLatestUpdateVariables(queryClient, variables);
      if (latest.cancelled === true) {
        return;
      }
      const noteKey = getNoteQueryKey({ client, path: { id: updated.id } });
      const listKey = listNotesQueryKey({ client });
      queryClient.setQueryData<NoteResponseDto>(noteKey, updated);
      queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
        updateNoteInList(current, updated),
      );
      clearOfflineNoteResolution(queryClient, updated.id);
      if (countPendingNoteMutations(queryClient) <= 1) {
        void queryClient.invalidateQueries({ queryKey: listKey });
      }
    },
  });

  queryClient.setMutationDefaults<void, Error, DeleteNoteMutationVariables, DeleteMutationContext>(
    DELETE_NOTE_MUTATION_KEY,
    {
      scope: OFFLINE_NOTE_MUTATION_SCOPE,
      gcTime: Number.POSITIVE_INFINITY,
      retry: shouldRetryOfflineMutation,
      mutationFn: async ({ id }) => {
        try {
          await deleteNote({ client, path: { id }, throwOnError: true });
        } catch (error: unknown) {
          // Offline (and concurrent) deletes are idempotent: a 404 means the Note is already gone.
          if (apiFailure(error)?.kind === 'not-found') {
            return;
          }
          throw error;
        }
      },
      onMutate: async (variables): Promise<DeleteMutationContext> => {
        const listKey = listNotesQueryKey({ client });
        await queryClient.cancelQueries({ queryKey: listKey });

        const previousLists =
          variables.queuedOffline === true
            ? undefined
            : queryClient.getQueriesData<NoteListCache>({ queryKey: listKey });

        queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
          removeNoteFromList(current, variables.id),
        );

        return previousLists === undefined ? {} : { previousLists };
      },
      onError: (_error, _variables, context) => {
        const listKey = listNotesQueryKey({ client });
        if (context?.previousLists !== undefined) {
          for (const [queryKey, data] of context.previousLists) {
            queryClient.setQueryData(queryKey, data);
          }
          return;
        }
        if (countPendingNoteMutations(queryClient) <= 1) {
          void queryClient.invalidateQueries({ queryKey: listKey });
        }
      },
      onSuccess: (_data, variables) => {
        clearOfflineNoteResolution(queryClient, variables.id);
        const listKey = listNotesQueryKey({ client });
        if (countPendingNoteMutations(queryClient) <= 1) {
          void queryClient.invalidateQueries({ queryKey: listKey });
        }
      },
    },
  );
}

export interface MergePendingCreateInput {
  readonly tempId: string;
  readonly title: string;
  readonly body: string;
}

/**
 * Merges an edit made to an Unsynced Note into its paused create mutation so reconnecting sends
 * one `POST /api/v1/notes` (with the original `Idempotency-Key`) instead of a create plus a patch.
 */
export function mergeEditIntoPendingCreate(
  queryClient: QueryClient,
  client: ApiClient,
  { tempId, title, body }: MergePendingCreateInput,
): boolean {
  const mutation = findPendingCreateMutation(queryClient, tempId);
  if (mutation === undefined || !isCreateVariables(mutation.state.variables)) {
    return false;
  }

  const trimmedTitle = title.trim();
  const trimmedBody = body.trim();
  const nextVariables: CreateNoteMutationVariables = {
    ...mutation.state.variables,
    title: trimmedTitle,
    body: trimmedBody,
  };
  mutation.state = {
    ...mutation.state,
    variables: nextVariables,
  };
  queryClient.getMutationCache().notify({
    type: 'updated',
    mutation,
    action: { type: 'pause' },
  });

  const noteKey = getNoteQueryKey({ client, path: { id: tempId } });
  const listKey = listNotesQueryKey({ client });
  const existing = queryClient.getQueryData<NoteResponseDto>(noteKey);
  const now = new Date().toISOString();
  const updatedNote: NoteResponseDto =
    existing === undefined
      ? {
          id: tempId,
          owner_id: '',
          title: trimmedTitle,
          body: trimmedBody,
          version: 1,
          created_at: nextVariables.createdAt,
          updated_at: now,
        }
      : {
          ...existing,
          title: trimmedTitle,
          body: trimmedBody,
          updated_at: now,
        };

  queryClient.setQueryData<NoteResponseDto>(noteKey, updatedNote);
  queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
    updateNoteInList(current, updatedNote),
  );
  return true;
}

/**
 * Cancels a paused create mutation for an Unsynced Note deleted before sync, removing it from
 * the queue and from all cached Note views so no HTTP request is sent when back online.
 */
export function cancelPendingCreate(
  queryClient: QueryClient,
  client: ApiClient,
  tempId: string,
): boolean {
  const mutation = findPendingCreateMutation(queryClient, tempId);
  if (mutation !== undefined && isCreateVariables(mutation.state.variables)) {
    const cancelledVariables: CreateNoteMutationVariables = {
      ...mutation.state.variables,
      cancelled: true,
    };
    mutation.state = {
      ...mutation.state,
      variables: cancelledVariables,
    };
    queryClient.getMutationCache().remove(mutation);
  }

  const noteKey = getNoteQueryKey({ client, path: { id: tempId } });
  const listKey = listNotesQueryKey({ client });
  queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
    removeNoteFromList(current, tempId),
  );
  queryClient.removeQueries({ queryKey: noteKey });
  return mutation !== undefined;
}

export interface MergePendingUpdateInput {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}

/**
 * Merges a subsequent offline edit to a synced Note into its already-paused update mutation,
 * preserving the original `baseVersion` and `If-Match` precondition it started from.
 */
export function mergeEditIntoPendingUpdate(
  queryClient: QueryClient,
  client: ApiClient,
  { id, title, body }: MergePendingUpdateInput,
): boolean {
  const mutation = findPendingUpdateMutation(queryClient, id);
  if (
    mutation === undefined ||
    !mutation.state.isPaused ||
    !isUpdateVariables(mutation.state.variables)
  ) {
    return false;
  }

  const trimmedTitle = title.trim();
  const trimmedBody = body.trim();
  const nextVariables: UpdateNoteMutationVariables = {
    ...mutation.state.variables,
    title: trimmedTitle,
    body: trimmedBody,
  };
  mutation.state = {
    ...mutation.state,
    variables: nextVariables,
  };
  queryClient.getMutationCache().notify({
    type: 'updated',
    mutation,
    action: { type: 'pause' },
  });

  const noteKey = getNoteQueryKey({ client, path: { id } });
  const listKey = listNotesQueryKey({ client });
  const existing = queryClient.getQueryData<NoteResponseDto>(noteKey);
  if (existing !== undefined) {
    const updatedNote: NoteResponseDto = {
      ...existing,
      title: trimmedTitle,
      body: trimmedBody,
    };
    queryClient.setQueryData<NoteResponseDto>(noteKey, updatedNote);
    queryClient.setQueriesData<NoteListCache>({ queryKey: listKey }, (current) =>
      updateNoteInList(current, updatedNote),
    );
  }
  return true;
}

/** Cancels any paused offline updates for `noteId` when the Note is deleted offline. */
export function cancelPendingUpdatesForNote(queryClient: QueryClient, noteId: string): void {
  const mutationCache = queryClient.getMutationCache();
  for (const mutation of mutationCache.findAll({
    mutationKey: UPDATE_NOTE_MUTATION_KEY,
    exact: true,
  })) {
    if (
      mutation.state.status === 'pending' &&
      mutation.state.isPaused &&
      isUpdateVariables(mutation.state.variables) &&
      mutation.state.variables.id === noteId
    ) {
      mutation.state = {
        ...mutation.state,
        variables: { ...mutation.state.variables, cancelled: true },
      };
      mutationCache.remove(mutation);
    }
  }
}
