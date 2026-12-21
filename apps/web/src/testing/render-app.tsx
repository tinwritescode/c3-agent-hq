import { attachQueryCacheTabSync } from '@c3/web-data-access/tab-sync';
import { createTestClients, type TestClientOptions } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { Fragment } from 'react';
import type { ComponentType } from 'react';
import { render } from 'vitest-browser-react';

import { type AppRouter, createAppRouter } from '../app-router';
import { createAuthTabSync, NOOP_AUTH_TAB_SYNC } from '../auth/auth-tab-sync';
import { handleUnauthorizedSession } from '../auth/route-guard';
import type { AuthSession, ClerkSignInProps } from '../auth/session-types';
import type { AuthMode } from '../env/schema';
import { Route as rootRoute } from '../routes/__root';

export interface RenderAppOptions extends TestClientOptions {
  /** Called with the app's router before anything renders. */
  readonly onRouter?: (router: AppRouter) => void;
  /** Custom auth session (e.g. shared across two rendered tabs in a tab-sync test). */
  readonly auth?: AuthSession;
  /** Enables real BroadcastChannel auth sync on this channel name. */
  readonly authSyncChannelName?: string;
  /** Enables real BroadcastChannel query cache sync on this channel name. */
  readonly querySyncChannelName?: string;
  /** Receives a disposer for any tab-sync channels opened by this render. */
  readonly onDispose?: (dispose: () => void) => void;
  /** Whether the test Owner starts signed in. Defaults to `true`. */
  readonly signedIn?: boolean;
  readonly authMode?: AuthMode;
  readonly defaultDevOwnerId?: string;
  readonly ClerkSignIn?: ComponentType<ClerkSignInProps>;
  readonly ClerkUserControl?: ComponentType;
}

/** Creates an in-memory auth session for component and route tests. */
export function createTestAuthSession(
  options: Pick<
    RenderAppOptions,
    'signedIn' | 'authMode' | 'defaultDevOwnerId' | 'ClerkSignIn' | 'ClerkUserControl'
  > = {},
): AuthSession {
  let signedIn = options.signedIn ?? true;
  const mode = options.authMode ?? 'dev-token';
  const defaultDevOwnerId = options.defaultDevOwnerId ?? 'dev-owner';
  return {
    getMode: () => mode,
    isSignedIn: () => Promise.resolve(signedIn),
    signInDev: () => {
      signedIn = true;
      return Promise.resolve();
    },
    signOut: () => {
      signedIn = false;
      return Promise.resolve();
    },
    clearLocalSession: () => {
      signedIn = false;
    },
    getDefaultDevOwnerId: () => Promise.resolve(defaultDevOwnerId),
    ...(options.ClerkSignIn === undefined ? {} : { ClerkSignIn: options.ClerkSignIn }),
    ...(options.ClerkUserControl === undefined
      ? {}
      : { ClerkUserControl: options.ClerkUserControl }),
  };
}

/**
 * Renders the app's real routes at `path`, in the browser only: `renderApp('/notes')`, or
 * `renderApp('/vi/notes')` in Vietnamese.
 */
export function renderApp(path: string, options: RenderAppOptions = {}): ReturnType<typeof render> {
  // The test page already has an <html>.
  Object.assign(rootRoute.options, { shellComponent: Fragment });
  // The memory history leaves the test page's own address as it is.
  setTestLocale({ fromPath: path });
  const auth = options.auth ?? createTestAuthSession(options);
  let querySync: ReturnType<typeof attachQueryCacheTabSync> | undefined;
  const authSyncController =
    options.authSyncChannelName === undefined
      ? undefined
      : createAuthTabSync({
          channelName: options.authSyncChannelName,
          onSignOutStart: () => {
            querySync?.pause();
          },
          onSignIn: () => {
            querySync?.resume();
          },
        });
  const authSync = authSyncController ?? NOOP_AUTH_TAB_SYNC;
  let router: AppRouter | undefined;
  const { api, queryClient, flags } = createTestClients({
    ...options,
    onUnauthorized: () => {
      options.onUnauthorized?.();
      if (router !== undefined) {
        handleUnauthorizedSession({ router, queryClient, auth, authSync });
      }
    },
  });
  const history = createMemoryHistory({ initialEntries: [path] });
  router = createAppRouter({
    api,
    queryClient,
    auth,
    flags,
    authSync,
    history,
    ...(options.reportError === undefined ? {} : { reportError: options.reportError }),
  });
  authSyncController?.attach({ router, queryClient, auth });
  querySync =
    options.querySyncChannelName === undefined
      ? undefined
      : attachQueryCacheTabSync({ queryClient, channelName: options.querySyncChannelName });
  options.onDispose?.(() => {
    authSync.dispose();
    querySync?.dispose();
  });
  options.onRouter?.(router);
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
