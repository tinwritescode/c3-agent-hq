import { apiFailure } from '@c3/web-data-access/errors';
import { loadNoteAttachments, loadNoteDetail } from '@c3/web-data-access/offline-query';
import {
  getSyncedNoteId,
  isTemporaryNoteId,
  isValidNoteRouteId,
} from '@c3/web-data-access/offline-sync';
import { NoteAttachments } from '@c3/web-feature-attachments';
import { NoteDetail, NoteDetailPending } from '@c3/web-feature-notes';
import { m } from '@c3/web-i18n';
import { Button } from '@c3/web-ui/button';
import { createFileRoute, Link, notFound, redirect } from '@tanstack/react-router';

import { notePreview, pageHead } from '../../seo/page-head';

export const Route = createFileRoute('/notes/$noteId')({
  loader: async ({ context: { api, queryClient }, params: { noteId } }) => {
    if (!isValidNoteRouteId(noteId)) {
      throw notFound();
    }
    const isUnsynced = isTemporaryNoteId(noteId);
    if (isUnsynced) {
      const syncedId = getSyncedNoteId(queryClient, noteId);
      if (syncedId !== undefined) {
        throw redirect({
          to: '/notes/$noteId',
          params: { noteId: syncedId },
          replace: true,
        });
      }
    }
    try {
      const note = await loadNoteDetail(queryClient, api, noteId);
      if (!isUnsynced) {
        await loadNoteAttachments(queryClient, api, noteId);
      }
      return note;
    } catch (error) {
      const failure = apiFailure(error);
      if (failure?.kind === 'not-found' || failure?.kind === 'invalid') {
        throw notFound();
      }
      throw error;
    }
  },
  head: ({ loaderData }) =>
    pageHead({
      title: loaderData
        ? m.note_page_title({ title: loaderData.title })
        : m.note_page_not_found_title(),
      description: notePreview(loaderData?.body) || m.note_page_description(),
      type: 'article',
    }),
  pendingComponent: NotePagePending,
  component: NotePage,
});

function NotePage() {
  const { noteId } = Route.useParams();
  const navigate = Route.useNavigate();

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-10">
      <div>
        <Button asChild variant="link" className="h-auto px-0">
          <Link to="/notes">{m.note_page_back()}</Link>
        </Button>
      </div>
      <NoteDetail
        key={noteId}
        noteId={noteId}
        onDeleted={async () => {
          await navigate({ to: '/notes', replace: true });
        }}
        onSavedAsNewNote={async (created) => {
          await navigate({
            to: '/notes/$noteId',
            params: { noteId: created.id },
            replace: true,
          });
        }}
        onSyncedNoteId={async (realId) => {
          await navigate({
            to: '/notes/$noteId',
            params: { noteId: realId },
            replace: true,
          });
        }}
      />
      {!isTemporaryNoteId(noteId) ? (
        <NoteAttachments key={`attachments-${noteId}`} noteId={noteId} />
      ) : null}
    </main>
  );
}

function NotePagePending() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-10">
      <div>
        <Button asChild variant="link" className="h-auto px-0">
          <Link to="/notes">{m.note_page_back()}</Link>
        </Button>
      </div>
      <NoteDetailPending />
    </main>
  );
}
