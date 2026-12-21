import { createApiClient } from '@c3/web-data-access/api-client';
import { apiFailure } from '@c3/web-data-access/errors';
import {
  CREATE_NOTE_MUTATION_KEY,
  DELETE_NOTE_MUTATION_KEY,
  OFFLINE_NOTE_MUTATION_SCOPE,
  UPDATE_NOTE_MUTATION_KEY,
} from '@c3/web-data-access/offline-sync';
import type { QueryCachePersistence } from '@c3/web-data-access/persister';
import { createQueryClient } from '@c3/web-data-access/query-client';
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import type { AnyRouter } from '@tanstack/react-router';
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query';
import { getGlobalStartContext } from '@tanstack/react-start';

import { serverApiConfig } from './api/server-config';
import { createAppRouter } from './app-router';
import { accessToken } from './auth/access-token';
import { authMode, receiveAuthMode } from './auth/auth-mode';
import { type AuthTabSync, NOOP_AUTH_TAB_SYNC } from './auth/auth-tab-sync-types';
import { handleUnauthorizedSession } from './auth/route-guard';
import { createAppAuthSession } from './auth/session';
import { publicEnv, receivePublicEnv } from './env/public-env';
import { authModeSchema, publicEnvSchema } from './env/schema';
import { createAppFeatureFlags, createAppFeatureFlagsProvider } from './flags/feature-flags';
import { observeBrowser } from './observability/browser';
import { reportError } from './observability/report-error';
import { saveRuntimeConfig } from './offline/runtime-config';

/**
 * Defers Note mutations triggered before the lazy `browser-sync` chunk finishes loading so fast
 * post-hydration clicks never fail with "No mutationFn found". `attachBrowserSync` overwrites
 * these defaults with the real implementations as soon as the chunk resolves.
 */
function registerDeferredNoteMutationDefaults(
  queryClient: QueryClient,
  ready: Promise<unknown>,
): void {
  const keys = [
    CREATE_NOTE_MUTATION_KEY,
    UPDATE_NOTE_MUTATION_KEY,
    DELETE_NOTE_MUTATION_KEY,
  ] as const;

  for (const key of keys) {
    const deferredMutationFn = async (
      variables: unknown,
      context: Parameters<
        NonNullable<ReturnType<QueryClient['getMutationDefaults']>['mutationFn']>
      >[1],
    ) => {
      await ready;
      const fn = queryClient.getMutationDefaults(key).mutationFn;
      if (fn === undefined || fn === deferredMutationFn) {
        throw new Error('Note mutation defaults were not registered');
      }
      const result: unknown = await fn(variables, context);
      return result;
    };

    const deferredOnMutate = async (
      variables: unknown,
      context: Parameters<
        NonNullable<ReturnType<QueryClient['getMutationDefaults']>['onMutate']>
      >[1],
    ) => {
      await ready;
      const handler = queryClient.getMutationDefaults(key).onMutate;
      if (handler === undefined || handler === deferredOnMutate) {
        return undefined;
      }
      const result: unknown = await handler(variables, context);
      return result;
    };

    const deferredOnSuccess = async (
      data: unknown,
      variables: unknown,
      onMutateResult: unknown,
      context: Parameters<
        NonNullable<ReturnType<QueryClient['getMutationDefaults']>['onSuccess']>
      >[3],
    ) => {
      await ready;
      const handler = queryClient.getMutationDefaults(key).onSuccess;
      if (handler === undefined || handler === deferredOnSuccess) {
        return undefined;
      }
      return handler(data, variables, onMutateResult, context);
    };

    const deferredOnError = async (
      error: Error,
      variables: unknown,
      onMutateResult: unknown,
      context: Parameters<
        NonNullable<ReturnType<QueryClient['getMutationDefaults']>['onError']>
      >[3],
    ) => {
      await ready;
      const handler = queryClient.getMutationDefaults(key).onError;
      if (handler === undefined || handler === deferredOnError) {
        return undefined;
      }
      return handler(error, variables, onMutateResult, context);
    };

    const deferredOnSettled = async (
      data: unknown,
      error: Error | null,
      variables: unknown,
      onMutateResult: unknown,
      context: Parameters<
        NonNullable<ReturnType<QueryClient['getMutationDefaults']>['onSettled']>
      >[4],
    ) => {
      await ready;
      const handler = queryClient.getMutationDefaults(key).onSettled;
      if (handler === undefined || handler === deferredOnSettled) {
        return undefined;
      }
      return handler(data, error, variables, onMutateResult, context);
    };

    queryClient.setMutationDefaults(key, {
      scope: OFFLINE_NOTE_MUTATION_SCOPE,
      onMutate: deferredOnMutate,
      mutationFn: deferredMutationFn,
      onSuccess: deferredOnSuccess,
      onError: deferredOnError,
      onSettled: deferredOnSettled,
    });
  }
}

/** On the server the router turns a loader's error into a page and tells nobody. */
function reportLoaderErrors(router: AnyRouter): void {
  for (const { status, error } of router.state.matches) {
    if (status === 'error' && apiFailure(error) === undefined) {
      reportError(error);
    }
  }
}

interface ConfiguredRouterOptions {
  /** Provided when booting from the static offline shell without SSR dehydration. */
  readonly initialApiBaseUrl?: string;
}

export interface ConfiguredRouter {
  readonly router: ReturnType<typeof createAppRouter>;
  readonly persistenceReady: Promise<QueryCachePersistence | undefined>;
}

/**
 * Builds the configured router, API client, QueryClient, and (in the browser) lazy-loaded
 * IndexedDB query cache persistence. Shared by SSR/hydration (`getRouter`) and offline shell boot.
 */
export function createConfiguredRouter({
  initialApiBaseUrl,
}: ConfiguredRouterOptions = {}): ConfiguredRouter {
  const auth = createAppAuthSession();
  const api = createApiClient({
    accessToken: () => accessToken(),
    ...(initialApiBaseUrl === undefined ? {} : { baseUrl: initialApiBaseUrl }),
  });
  const flags = createAppFeatureFlags();
  if (initialApiBaseUrl !== undefined) {
    flags.setProvider(createAppFeatureFlagsProvider(publicEnv()));
  }
  let router: ReturnType<typeof createAppRouter> | undefined;
  let activeSync: AuthTabSync | undefined;
  let pending: 'signed-in' | 'signed-out' | undefined;
  const emitAuth = (kind: 'signed-in' | 'signed-out') => {
    if (activeSync) {
      if (kind === 'signed-in') {
        activeSync.notifySignedIn();
      } else {
        activeSync.notifySignedOut();
      }
    } else {
      pending = kind;
    }
  };
  const authSync: AuthTabSync = import.meta.env.SSR
    ? NOOP_AUTH_TAB_SYNC
    : {
        notifySignedIn: () => {
          emitAuth('signed-in');
        },
        notifySignedOut: () => {
          emitAuth('signed-out');
        },
        dispose: () => {
          activeSync?.dispose();
        },
      };
  const queryClient = createQueryClient({
    reportError,
    onUnauthorized: () => {
      if (import.meta.env.SSR || router === undefined) {
        return;
      }
      handleUnauthorizedSession({ router, queryClient, auth, authSync });
    },
  });
  router = createAppRouter({ api, queryClient, auth, flags, authSync, reportError });

  if (!import.meta.env.SSR && typeof navigator !== 'undefined') {
    // TanStack Query's onlineManager defaults to true even when booting an offline shell reload.
    onlineManager.setOnline(navigator.onLine);
  }

  // Load offline mutation defaults, IndexedDB persistence, and cross-tab sync in one lazy chunk
  // outside the initial route entry.
  const activeRouter = router;
  const persistenceReady: Promise<QueryCachePersistence | undefined> = import.meta.env.SSR
    ? Promise.resolve(undefined)
    : import('./offline/browser-sync').then(({ attachBrowserSync }) => {
        const handles = attachBrowserSync(
          { router: activeRouter, queryClient, auth, api },
          pending,
        );
        activeSync = handles.authSync;
        pending = undefined;
        return handles.persistence;
      });
  if (!import.meta.env.SSR) {
    registerDeferredNoteMutationDefaults(queryClient, persistenceReady);
  }

  if (import.meta.env.SSR) {
    api.setConfig(serverApiConfig());
    flags.setProvider(createAppFeatureFlagsProvider(publicEnv()));
    const { nonce } = getGlobalStartContext() ?? {};
    // In the browser the router reads the nonce from the page.
    router.update({ ...router.options, ssr: nonce === undefined ? {} : { nonce } });
  }
  router.update({
    ...router.options,
    dehydrate: () => {
      reportLoaderErrors(router);
      return { publicEnv: publicEnv(), authMode: authMode() };
    },
    // Runs before the first render and before the cached queries arrive, whose keys hold the API URL.
    hydrate: (dehydrated) => {
      const env = publicEnvSchema.parse(dehydrated['publicEnv']);
      const mode = authModeSchema.parse(dehydrated['authMode']);
      receivePublicEnv(env);
      receiveAuthMode(mode);
      api.setConfig({ baseUrl: env.PUBLIC_API_URL });
      flags.setProvider(createAppFeatureFlagsProvider(env));
      saveRuntimeConfig({ publicEnv: env, authMode: mode });
      observeBrowser({ env, router });
    },
  });
  setupRouterSsrQueryIntegration({ router, queryClient });
  return { router, persistenceReady };
}

/** TanStack Start calls this once per tab in the browser, and once per request on the server. */
export function getRouter() {
  return createConfiguredRouter().router;
}
