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
import { UploadIcon } from '@c3/web-ui/icon';
import { createFileRoute, Link, stripSearchParams } from '@tanstack/react-router';

import { Page } from '../../layout/page';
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
    <Page className="flex flex-col gap-6 sm:gap-8">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-3xl font-semibold tracking-tight max-sm:basis-full">
          {m.notes_page_heading()}
        </h1>
        <FeatureFlag flag="note-import">
          <Button asChild variant="ghost" size="sm" className="max-sm:-ml-2.5">
            <Link to="/notes/import">
              <UploadIcon />
              {m.notes_page_import_link()}
            </Link>
          </Button>
        </FeatureFlag>
        <NoteExport />
      </div>
      <div className="grid items-start gap-8 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="lg:sticky lg:top-24">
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
        </div>
        <NoteList
          search={search}
          onSearchChange={(next) => {
            void navigate({ search: toNotesSearchParams(next), replace: true });
          }}
          renderNoteLink={(note, children) => (
            <Link
              to="/notes/$noteId"
              params={{ noteId: note.id }}
              className="focus-ring flex min-w-0 flex-1 rounded-[inherit]"
            >
              {children}
            </Link>
          )}
        />
      </div>
      <OfflineSyncConflictHost
        onOpenNote={async (noteId) => {
          await navigate({ to: '/notes/$noteId', params: { noteId } });
        }}
      />
    </Page>
  );
}
