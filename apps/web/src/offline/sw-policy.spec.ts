import { expect, test } from 'vitest';

import {
  isCacheableStaticAsset,
  isCacheableStaticResponse,
  isOfflineNavigationPath,
  OFFLINE_SHELL_PATH,
  renderOfflineShellHtml,
  renderServiceWorker,
} from './sw-policy';

const ORIGIN = 'https://notes.example.com';

function basicResponse(contentType: string, ok = true) {
  return {
    ok,
    type: 'basic' as const,
    headers: new Headers({ 'Content-Type': contentType }),
  };
}

test('allows only same-origin static assets and rejects API, server functions, SSR pages, and cross-origin URLs', () => {
  // Allowed same-origin static assets
  expect(isCacheableStaticAsset(new URL('/assets/index-abc123.js', ORIGIN), ORIGIN)).toBe(true);
  expect(isCacheableStaticAsset(new URL('/assets/app-abc123.css', ORIGIN), ORIGIN)).toBe(true);
  expect(isCacheableStaticAsset(new URL('/icons/icon-192.png', ORIGIN), ORIGIN)).toBe(true);
  expect(isCacheableStaticAsset(new URL('/icons/icon-512.png', ORIGIN), ORIGIN)).toBe(true);
  expect(isCacheableStaticAsset(new URL('/favicon.svg', ORIGIN), ORIGIN)).toBe(true);
  expect(isCacheableStaticAsset(new URL('/manifest.webmanifest', ORIGIN), ORIGIN)).toBe(true);
  expect(isCacheableStaticAsset(new URL(OFFLINE_SHELL_PATH, ORIGIN), ORIGIN)).toBe(true);

  // Never cache API endpoints, server functions, SSR HTML routes, the SW script, or other origins
  expect(isCacheableStaticAsset(new URL('/api/v1/notes', ORIGIN), ORIGIN)).toBe(false);
  expect(isCacheableStaticAsset(new URL('/api/v1/notes/123', ORIGIN), ORIGIN)).toBe(false);
  expect(isCacheableStaticAsset(new URL('/api', ORIGIN), ORIGIN)).toBe(false);
  expect(isCacheableStaticAsset(new URL('/_serverFn/dev-token', ORIGIN), ORIGIN)).toBe(false);
  expect(isCacheableStaticAsset(new URL('/notes', ORIGIN), ORIGIN)).toBe(false);
  expect(
    isCacheableStaticAsset(new URL('/notes/550e8400-e29b-41d4-a716-446655440000', ORIGIN), ORIGIN),
  ).toBe(false);
  expect(isCacheableStaticAsset(new URL('/vi/notes', ORIGIN), ORIGIN)).toBe(false);
  expect(isCacheableStaticAsset(new URL('/sign-in', ORIGIN), ORIGIN)).toBe(false);
  expect(isCacheableStaticAsset(new URL('/sw.js', ORIGIN), ORIGIN)).toBe(false);
  expect(isCacheableStaticAsset(new URL('https://api.example.com/api/v1/notes'), ORIGIN)).toBe(
    false,
  );
  expect(isCacheableStaticAsset(new URL('https://api.example.com/assets/index.js'), ORIGIN)).toBe(
    false,
  );
});

test('allows offline navigation shell fallback for app pages only, never API or server functions', () => {
  expect(isOfflineNavigationPath(new URL('/notes', ORIGIN), ORIGIN)).toBe(true);
  expect(isOfflineNavigationPath(new URL('/vi/notes/123', ORIGIN), ORIGIN)).toBe(true);
  expect(isOfflineNavigationPath(new URL('/api/v1/notes', ORIGIN), ORIGIN)).toBe(false);
  expect(isOfflineNavigationPath(new URL('/_serverFn/auth', ORIGIN), ORIGIN)).toBe(false);
  expect(isOfflineNavigationPath(new URL('https://other.example.com/notes'), ORIGIN)).toBe(false);
});

test('refuses to cache API JSON, problem+json, SSE, non-basic, or error responses', () => {
  expect(isCacheableStaticResponse(basicResponse('text/javascript; charset=utf-8'))).toBe(true);
  expect(isCacheableStaticResponse(basicResponse('text/css'))).toBe(true);
  expect(isCacheableStaticResponse(basicResponse('image/png'))).toBe(true);
  expect(isCacheableStaticResponse(basicResponse('application/manifest+json'))).toBe(true);

  expect(isCacheableStaticResponse(basicResponse('application/json; charset=utf-8'))).toBe(false);
  expect(isCacheableStaticResponse(basicResponse('application/problem+json'))).toBe(false);
  expect(isCacheableStaticResponse(basicResponse('text/event-stream'))).toBe(false);
  expect(isCacheableStaticResponse(basicResponse('text/javascript', false))).toBe(false);
  expect(
    isCacheableStaticResponse({
      ok: true,
      type: 'cors',
      headers: new Headers({ 'Content-Type': 'text/javascript' }),
    }),
  ).toBe(false);
});

test('renders static offline shell with zero inline scripts or inline styles', () => {
  const html = renderOfflineShellHtml({
    entryScript: '/assets/index-123.js',
    stylesheets: ['/assets/app-456.css'],
  });

  expect(html).toContain('<body data-offline-shell="true">');
  expect(html).toContain('<script type="module" src="/assets/index-123.js"></script>');
  expect(html).toContain('<link rel="stylesheet" href="/assets/app-456.css" />');
  expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/u);
  expect(html).not.toContain('<style');
});

test('generated service worker embeds only static precache URLs and excludes API data', () => {
  const sw = renderServiceWorker({
    cacheName: 'c3-static-deadbeef1234',
    precacheUrls: ['/offline-shell.html', '/assets/index-123.js', '/manifest.webmanifest'],
  });

  expect(sw).toContain('c3-static-deadbeef1234');
  expect(sw).toContain('application/problem+json');
  expect(sw).toContain("pathname.startsWith('/api/')");
  expect(sw).toContain("pathname.startsWith('/_serverFn')");
});
