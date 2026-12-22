import { AgentHqWorkspaceHost } from '@c3/web-feature-agents';
import { m } from '@c3/web-i18n';
import { createFileRoute } from '@tanstack/react-router';

import { Page } from '../../layout/page';
import { pageHead } from '../../seo/page-head';

export const Route = createFileRoute('/agents/')({
  head: () =>
    pageHead({
      title: m.agents_page_title(),
      description: m.agents_page_description(),
    }),
  component: AgentsPage,
});

function AgentsPage() {
  return (
    <Page className="flex flex-col gap-6 sm:gap-8">
      <AgentHqWorkspaceHost />
    </Page>
  );
}
