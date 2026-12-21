import { useUnclaimedOfflineResolution } from '@c3/web-data-access/offline-sync';
import { lazy, Suspense } from 'react';

const OfflineSyncConflictDialogs = lazy(() => import('./offline-sync-conflict-dialogs'));

export interface OfflineSyncConflictHostProps {
  /** Navigates to a Note page when resolving a conflict from another route (such as `/notes`). */
  readonly onOpenNote?: (noteId: string) => void | Promise<void>;
}

/**
 * Lightweight host mounted at the `/notes` layout route. Lazy-loads the Edit Conflict / Deleted
 * Elsewhere dialog only when a resumed offline edit hits 412/409/404 away from that Note's page.
 */
export function OfflineSyncConflictHost({ onOpenNote }: OfflineSyncConflictHostProps = {}) {
  const resolution = useUnclaimedOfflineResolution();
  if (resolution === undefined) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <OfflineSyncConflictDialogs resolution={resolution} onOpenNote={onOpenNote} />
    </Suspense>
  );
}
