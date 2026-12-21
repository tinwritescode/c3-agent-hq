import type { ApiClient } from '@c3/web-data-access/api-client';
import { registerOfflineNoteMutations } from '@c3/web-data-access/offline-mutations';
import {
  attachQueryCachePersistence,
  createIndexedDbPersister,
  type QueryCachePersistence,
} from '@c3/web-data-access/persister';
import { attachQueryCacheTabSync } from '@c3/web-data-access/tab-sync';

import { type AuthTabSyncTarget, createAuthTabSync } from '../auth/auth-tab-sync';
import type { AuthTabSync } from '../auth/auth-tab-sync-types';

export interface BrowserSyncTarget extends AuthTabSyncTarget {
  readonly api: ApiClient;
}

export interface BrowserSyncHandles {
  readonly persistence: QueryCachePersistence;
  readonly authSync: AuthTabSync;
}

/**
 * Attaches offline Note mutation defaults, IndexedDB persistence, and cross-tab auth/query sync
 * in a single lazy browser chunk. Registers mutation defaults before hydrating paused mutations.
 */
export function attachBrowserSync(
  target: BrowserSyncTarget,
  pending?: 'signed-in' | 'signed-out',
): BrowserSyncHandles {
  registerOfflineNoteMutations(target.queryClient, target.api);
  const persistence = attachQueryCachePersistence({
    queryClient: target.queryClient,
    persister: createIndexedDbPersister(),
  });
  const querySync = attachQueryCacheTabSync({ queryClient: target.queryClient });
  const authController = createAuthTabSync({
    onSignOutStart: querySync.pause,
    onSignIn: querySync.resume,
  });
  authController.attach(target);

  if (pending === 'signed-in') {
    authController.notifySignedIn();
  } else if (pending === 'signed-out') {
    authController.notifySignedOut();
  }

  return {
    persistence,
    authSync: {
      notifySignedIn: authController.notifySignedIn,
      notifySignedOut: authController.notifySignedOut,
      dispose: () => {
        authController.dispose();
        querySync.dispose();
      },
    },
  };
}
