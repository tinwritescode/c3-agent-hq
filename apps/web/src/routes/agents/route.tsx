import { createFileRoute, Outlet } from '@tanstack/react-router';

import { requireSignedIn } from '../../auth/route-guard';

export const Route = createFileRoute('/agents')({
  beforeLoad: ({ context, location }) => requireSignedIn({ context, location }),
  component: AgentsLayout,
});

function AgentsLayout() {
  return <Outlet />;
}
