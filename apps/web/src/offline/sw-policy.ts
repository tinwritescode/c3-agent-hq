export const STATIC_CACHE_PREFIX = 'c3-static-';
export const OFFLINE_SHELL_PATH = '/offline-shell.html';

/** Static files in `apps/web/public/` that the service worker precaches. */
export const STATIC_PUBLIC_ASSETS: readonly string[] = [
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
];

const EXACT_STATIC_PATHS: ReadonlySet<string> = new Set([
  OFFLINE_SHELL_PATH,
  ...STATIC_PUBLIC_ASSETS,
]);

const STATIC_PREFIXES = ['/assets/', '/icons/'] as const;

const FORBIDDEN_DATA_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'application/json',
  'application/problem+json',
  'text/event-stream',
]);

/**
 * Returns `true` only for same-origin static assets (built scripts/styles, icons, web manifest,
 * and the static offline shell). Explicitly refuses API routes, server functions, SSR HTML pages,
 * the service worker script itself, and every cross-origin request.
 */
export function isCacheableStaticAsset(url: URL, origin: string): boolean {
  if (url.origin !== origin) {
    return false;
  }
  const { pathname } = url;
  if (
    pathname === '/sw.js' ||
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/_serverFn')
  ) {
    return false;
  }
  if (EXACT_STATIC_PATHS.has(pathname)) {
    return true;
  }
  return STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Navigation requests for app pages may fall back to the static offline shell when the network is
 * unreachable. API and server-function paths never fall back to HTML.
 */
export function isOfflineNavigationPath(url: URL, origin: string): boolean {
  if (url.origin !== origin) {
    return false;
  }
  const { pathname } = url;
  return pathname !== '/api' && !pathname.startsWith('/api/') && !pathname.startsWith('/_serverFn');
}

/**
 * Defense in depth on responses before writing to Cache Storage: only same-origin (`basic`) 2xx
 * responses whose media type is not API JSON or SSE may be cached.
 */
export function isCacheableStaticResponse(
  response: Pick<Response, 'ok' | 'type' | 'headers'>,
): boolean {
  if (!response.ok || response.type !== 'basic') {
    return false;
  }
  const contentType = response.headers.get('content-type') ?? '';
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return !FORBIDDEN_DATA_CONTENT_TYPES.has(mediaType);
}

export interface OfflineShellAssets {
  readonly entryScript: string;
  readonly stylesheets: readonly string[];
}

/**
 * Renders the static offline app shell HTML. Contains zero Owner data, zero inline scripts, and
 * zero inline styles so it never violates CSP or caches API payloads.
 */
export function renderOfflineShellHtml({ entryScript, stylesheets }: OfflineShellAssets): string {
  const stylesheetLinks = stylesheets
    .map((href) => `    <link rel="stylesheet" href="${href}" />`)
    .join('\n');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#00774e" />
    <title>C3 Notes</title>
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="apple-touch-icon" href="/icons/icon-192.png" />
${stylesheetLinks}
  </head>
  <body data-offline-shell="true">
    <div id="offline-root"></div>
    <script type="module" src="${entryScript}"></script>
  </body>
</html>
`;
}

export interface ServiceWorkerConfig {
  readonly cacheName: string;
  readonly precacheUrls: readonly string[];
}

/**
 * Generates the static-assets-only service worker script embedded into the built client output.
 * Mirrors `isCacheableStaticAsset`, `isOfflineNavigationPath`, and `isCacheableStaticResponse`.
 */
export function renderServiceWorker({ cacheName, precacheUrls }: ServiceWorkerConfig): string {
  return `/* C3 static-assets-only service worker. Never caches API data or SSR HTML. */
const CACHE_NAME = ${JSON.stringify(cacheName)};
const CACHE_PREFIX = ${JSON.stringify(STATIC_CACHE_PREFIX)};
const OFFLINE_SHELL = ${JSON.stringify(OFFLINE_SHELL_PATH)};
const PRECACHE_URLS = ${JSON.stringify(precacheUrls)};
const EXACT_STATIC_PATHS = new Set(${JSON.stringify([...EXACT_STATIC_PATHS])});
const STATIC_PREFIXES = ${JSON.stringify([...STATIC_PREFIXES])};
const FORBIDDEN_MEDIA_TYPES = new Set(${JSON.stringify([...FORBIDDEN_DATA_CONTENT_TYPES])});

function isCacheableStaticAsset(url) {
  if (url.origin !== self.location.origin) {
    return false;
  }
  const { pathname } = url;
  if (
    pathname === '/sw.js' ||
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/_serverFn')
  ) {
    return false;
  }
  if (EXACT_STATIC_PATHS.has(pathname)) {
    return true;
  }
  return STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isOfflineNavigationPath(url) {
  if (url.origin !== self.location.origin) {
    return false;
  }
  const { pathname } = url;
  return (
    pathname !== '/api' && !pathname.startsWith('/api/') && !pathname.startsWith('/_serverFn')
  );
}

function isCacheableStaticResponse(response) {
  if (!response.ok || response.type !== 'basic') {
    return false;
  }
  const contentType = response.headers.get('content-type') || '';
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  return !FORBIDDEN_MEDIA_TYPES.has(mediaType);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Navigations are network-first and never cached; only fall back to the static shell offline.
  if (request.mode === 'navigate' && isOfflineNavigationPath(url)) {
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await caches.match(OFFLINE_SHELL);
        if (cached) {
          return cached;
        }
        return new Response('Offline', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }),
    );
    return;
  }

  if (!isCacheableStaticAsset(url)) {
    return;
  }

  event.respondWith(
    caches.match(request).then(async (cached) => {
      if (cached) {
        return cached;
      }
      const response = await fetch(request);
      if (isCacheableStaticResponse(response)) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    }),
  );
});
`;
}
