import { m } from '@c3/web-i18n';
import { Skeleton } from '@c3/web-ui/skeleton';
import { lazy, Suspense, useSyncExternalStore } from 'react';

const AgentHqWorkspace = lazy(() => import('./agent-hq-workspace'));

const subscribeNoop = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

function WorkspaceLoadingSkeleton() {
  return (
    <output aria-label={m.agents_loading_label()} className="flex flex-col gap-6">
      <Skeleton className="h-14 w-full rounded-2xl" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Skeleton className="h-96 w-full rounded-2xl" />
        <div className="flex flex-col gap-4">
          <Skeleton className="h-44 w-full rounded-2xl" />
          <Skeleton className="h-44 w-full rounded-2xl" />
        </div>
      </div>
    </output>
  );
}

/**
 * Lazy-loaded client boundary for `/agents` so Agent HQ code stays out of the shared route bundle
 * and hydrates cleanly even when IndexedDB restores cached queries on reload.
 */
export function AgentHqWorkspaceHost() {
  const hydrated = useSyncExternalStore(subscribeNoop, getClientSnapshot, getServerSnapshot);
  if (!hydrated) {
    return <WorkspaceLoadingSkeleton />;
  }
  return (
    <Suspense fallback={<WorkspaceLoadingSkeleton />}>
      <AgentHqWorkspace />
    </Suspense>
  );
}
