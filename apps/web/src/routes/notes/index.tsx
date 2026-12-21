import { FeatureFlag } from '@c3/web-data-access/feature-flags';
import { loadNotesList } from '@c3/web-data-access/offline-query';
import { NewNoteAttachmentPicker } from '@c3/web-feature-attachments';
import { NoteExport } from '@c3/web-feature-export';
import {
  CreateNoteForm,
  DEFAULT_NOTES_SEARCH,
  NoteList,
  notesSearchSchema,
  OfflineSyncConflictHost,
  toNotesSearchParams,
} from '@c3/web-feature-notes';
import { m } from '@c3/web-i18n';
import { Button } from '@c3/web-ui/button';
import { createFileRoute, Link, stripSearchParams } from '@tanstack/react-router';

import { pageHead } from '../../seo/page-head';

export const Route = createFileRoute('/notes/')({
  validateSearch: notesSearchSchema,
  search: {
    middlewares: [stripSearchParams(DEFAULT_NOTES_SEARCH)],
  },
  loader: async ({ context: { api, queryClient } }) => {
    await loadNotesList(queryClient, api);
  },
  head: ({ match }) =>
    pageHead({
      title: match.search.q
        ? m.notes_page_search_title({ query: match.search.q })
        : m.notes_page_title(),
      description: m.notes_page_description(),
    }),
  component: NotesPage,
});

function NotesPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-10">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">{m.notes_page_heading()}</h1>
        <FeatureFlag flag="note-import">
          <Button asChild variant="outline" size="sm">
            <Link to="/notes/import">{m.notes_page_import_link()}</Link>
          </Button>
        </FeatureFlag>
      </div>
      <NoteExport />
      <CreateNoteForm
        renderAttachments={({ saveNoteFirst, isSavingNote }) => (
          <NewNoteAttachmentPicker
            saveNoteFirst={saveNoteFirst}
            isSavingNote={isSavingNote}
            onAttached={(noteId) => {
              void navigate({ to: '/notes/$noteId', params: { noteId } });
            }}
          />
        )}
      />
      <NoteList
        search={search}
        onSearchChange={(next) => {
          void navigate({ search: toNotesSearchParams(next), replace: true });
        }}
        renderNoteLink={(note, children) => (
          <Link
            to="/notes/$noteId"
            params={{ noteId: note.id }}
            className="hover:bg-accent/50 -m-4 flex flex-1 rounded-md p-4 transition-colors outline-none"
          >
            {children}
          </Link>
        )}
      />
      <OfflineSyncConflictHost
        onOpenNote={async (noteId) => {
          await navigate({ to: '/notes/$noteId', params: { noteId } });
        }}
      />
    </main>
  );
}
