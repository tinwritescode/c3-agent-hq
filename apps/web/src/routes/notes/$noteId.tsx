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
import { createFileRoute, notFound, redirect } from '@tanstack/react-router';

import { BackLink } from '../../layout/back-link';
import { Page } from '../../layout/page';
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

/** The Note, with its Attachments beside it where there is room. */
const COLUMNS = 'grid w-full items-start gap-10 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-14';

function NotePage() {
  const { noteId } = Route.useParams();
  const navigate = Route.useNavigate();

  return (
    <Page className="flex flex-col items-start gap-5">
      <BackLink>{m.note_page_back()}</BackLink>
      <div className={COLUMNS}>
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
      </div>
    </Page>
  );
}

function NotePagePending() {
  return (
    <Page className="flex flex-col items-start gap-5">
      <BackLink>{m.note_page_back()}</BackLink>
      <div className={COLUMNS}>
        <NoteDetailPending />
      </div>
    </Page>
  );
}
