import { NoteEventsProvider } from '@c3/web-data-access/note-events';
import { createFileRoute, Outlet } from '@tanstack/react-router';

import { requireSignedIn } from '../../auth/route-guard';

export const Route = createFileRoute('/notes')({
  beforeLoad: ({ context, location }) => requireSignedIn({ context, location }),
  component: NotesLayout,
});

function NotesLayout() {
  return (
    <NoteEventsProvider>
      <Outlet />
    </NoteEventsProvider>
  );
}
