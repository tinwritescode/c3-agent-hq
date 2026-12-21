import { NoteImport } from '@c3/web-feature-import';
import { m } from '@c3/web-i18n';
import { Button } from '@c3/web-ui/button';
import { createFileRoute, Link, notFound } from '@tanstack/react-router';
import { z } from 'zod';

import { BackLink } from '../../layout/back-link';
import { Page } from '../../layout/page';
import { pageHead } from '../../seo/page-head';

const importSearchSchema = z.object({
  job: z.uuid().optional().catch(undefined),
});

export const Route = createFileRoute('/notes/import')({
  validateSearch: importSearchSchema,
  beforeLoad: ({ context }) => {
    if (!context.flags.isEnabled('note-import')) {
      throw notFound();
    }
  },
  head: () =>
    pageHead({
      title: m.import_page_title(),
      description: m.import_page_description(),
    }),
  component: ImportNotesPage,
});

function ImportNotesPage() {
  const { job } = Route.useSearch();
  const navigate = Route.useNavigate();

  return (
    <Page narrow className="flex flex-col items-start gap-5">
      <BackLink>{m.import_page_back_to_notes()}</BackLink>
      <div className="mb-3 flex flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight">{m.import_page_heading()}</h1>
        <p className="text-muted-foreground max-w-prose text-sm/relaxed text-pretty">
          {m.import_page_description()}
        </p>
      </div>

      <NoteImport
        initialJobId={job}
        completedAction={
          <Button asChild size="sm">
            <Link to="/notes">{m.import_page_view_notes()}</Link>
          </Button>
        }
        onJobIdChange={(jobId) => {
          void navigate({
            search: jobId === null ? {} : { job: jobId },
            replace: true,
          });
        }}
      />
    </Page>
  );
}
