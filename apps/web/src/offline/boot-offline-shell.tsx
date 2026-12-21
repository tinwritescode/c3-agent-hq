import { getLocale, m } from '@c3/web-i18n';
import { BrandMark } from '@c3/web-ui/brand-mark';
import { RouterProvider } from '@tanstack/react-router';
import { Fragment, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { z } from 'zod';

import { receiveAuthMode } from '../auth/auth-mode';
import { receivePublicEnv } from '../env/public-env';
import { authModeSchema, publicEnvSchema } from '../env/schema';
import { createConfiguredRouter } from '../router';
import { Route as rootRoute } from '../routes/__root';

import { RUNTIME_CONFIG_STORAGE_KEY, type RuntimeConfig } from './runtime-config';

const runtimeConfigSchema = z.object({
  publicEnv: publicEnvSchema,
  authMode: authModeSchema,
});

function loadRuntimeConfig(): RuntimeConfig | undefined {
  if (typeof globalThis.localStorage === 'undefined') {
    return undefined;
  }
  try {
    const raw = globalThis.localStorage.getItem(RUNTIME_CONFIG_STORAGE_KEY);
    if (raw === null) {
      return undefined;
    }
    const parsed = runtimeConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Boots the app when the service worker serves `/offline-shell.html` while the network is off.
 * Restores runtime config and the IndexedDB query cache before loading the matched route so
 * previously seen Notes render without any network requests.
 */
export async function bootOfflineShell(): Promise<void> {
  const rootElement = document.getElementById('offline-root');
  if (rootElement === null) {
    return;
  }

  document.documentElement.lang = getLocale();
  const config = loadRuntimeConfig();
  if (config === undefined) {
    createRoot(rootElement).render(
      <StrictMode>
        <main className="mx-auto flex min-h-[70vh] max-w-md flex-col items-start justify-center gap-3 px-4 sm:px-6">
          <BrandMark className="mb-4 size-10" />
          <h1 className="text-3xl font-semibold tracking-tight">{m.offline_banner_title()}</h1>
          <p className="text-muted-foreground text-base/relaxed">
            {m.offline_banner_unavailable()}
          </p>
        </main>
      </StrictMode>,
    );
    return;
  }

  receivePublicEnv(config.publicEnv);
  receiveAuthMode(config.authMode);

  // `offline-shell.html` already provides the outer `<html>` and `<body>`.
  Object.assign(rootRoute.options, { shellComponent: Fragment });

  const { router, persistenceReady } = createConfiguredRouter({
    initialApiBaseUrl: config.publicEnv.PUBLIC_API_URL,
  });
  const persistence = await persistenceReady;
  await persistence?.restored;
  await router.load();

  createRoot(rootElement).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}
