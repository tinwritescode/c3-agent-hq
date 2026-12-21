import { type ApiClient, ApiProvider } from '@c3/web-data-access/api-client';
import { apiFailure } from '@c3/web-data-access/errors';
import { type FeatureFlagClient, FeatureFlagProvider } from '@c3/web-data-access/feature-flags';
import { localeRewrite } from '@c3/web-i18n';
import type { QueryClient } from '@tanstack/react-query';
import { createRouter, type ErrorComponentProps, type RouterHistory } from '@tanstack/react-router';
import { lazy, Suspense } from 'react';

import { type AuthTabSync, NOOP_AUTH_TAB_SYNC } from './auth/auth-tab-sync-types';
import type { AuthSession } from './auth/session-types';
import { NotFound } from './errors/not-found';
import { routeTree } from './generated/route-tree.gen';

// Error pages are never shown on a healthy first visit; load them on demand to keep every route
// under its bundle budget.
const LazyRouteError = lazy(async () => {
  const { RouteError } = await import('./errors/route-error');
  return { default: RouteError };
});

function DeferredRouteError(props: ErrorComponentProps) {
  return (
    <Suspense fallback={null}>
      <LazyRouteError {...props} />
    </Suspense>
  );
}

/** What every route's loader gets as `context`. */
export interface RouterContext {
  readonly api: ApiClient;
  readonly queryClient: QueryClient;
  readonly auth: AuthSession;
  readonly flags: FeatureFlagClient;
  readonly authSync: AuthTabSync;
}

interface AppRouterOptions extends Omit<RouterContext, 'authSync'> {
  readonly authSync?: AuthTabSync;
  /** Gets the errors a component threw. A failed request is reported where it fails, by Query. */
  readonly reportError?: (error: unknown) => void;
  /** Tests pass a memory history; the app uses the address bar. */
  readonly history?: RouterHistory;
}

/**
 * Delay before a route's `pendingComponent` mounts, and the shortest time it stays once shown.
 * Fast responses never flash a skeleton; slow ones transition steadily.
 */
export const DEFAULT_PENDING_MS = 200;
export const DEFAULT_PENDING_MIN_MS = 300;

/** The routes with the app's defaults. `router.tsx` adds what only a running server provides. */
export function createAppRouter({
  api,
  queryClient,
  auth,
  flags,
  authSync = NOOP_AUTH_TAB_SYNC,
  reportError = () => {},
  ...options
}: AppRouterOptions) {
  return createRouter({
    ...options,
    routeTree,
    rewrite: localeRewrite,
    context: { api, queryClient, auth, flags, authSync },
    defaultErrorComponent: DeferredRouteError,
    defaultNotFoundComponent: NotFound,
    defaultOnCatch: (error: unknown) => {
      if (apiFailure(error) === undefined) {
        reportError(error);
      }
    },
    defaultPendingMs: DEFAULT_PENDING_MS,
    defaultPendingMinMs: DEFAULT_PENDING_MIN_MS,
    defaultPreload: 'intent',
    // Query decides what is stale, for preloading too.
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
    Wrap: ({ children }) => (
      <FeatureFlagProvider client={flags}>
        <ApiProvider client={api}>{children}</ApiProvider>
      </FeatureFlagProvider>
    ),
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;
