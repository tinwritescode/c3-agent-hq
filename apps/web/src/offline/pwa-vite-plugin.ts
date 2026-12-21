import { createHash } from 'node:crypto';

import type { Plugin } from 'vite';

import {
  OFFLINE_SHELL_PATH,
  renderOfflineShellHtml,
  renderServiceWorker,
  STATIC_CACHE_PREFIX,
  STATIC_PUBLIC_ASSETS,
} from './sw-policy.ts';

const STATIC_ASSET_EXTENSIONS = /\.(?:css|svg|png|woff2|ico|webp)$/u;

/**
 * Emits `/offline-shell.html` and `/sw.js` at the end of the client production build so the
 * service worker precaches the exact hashed static assets and never caches API data or SSR HTML.
 */
export function pwaAssets(): Plugin {
  return {
    name: 'c3:pwa-assets',
    apply: 'build',
    enforce: 'post',
    applyToEnvironment: ({ name }) => name === 'client',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        let entryScript: string | undefined;
        const stylesheets: string[] = [];
        const builtAssets: string[] = [];

        for (const output of Object.values(bundle)) {
          if (output.type === 'chunk') {
            const url = `/${output.fileName}`;
            builtAssets.push(url);
            if (output.isEntry) {
              entryScript = url;
            }
          } else if (STATIC_ASSET_EXTENSIONS.test(output.fileName)) {
            const url = `/${output.fileName}`;
            builtAssets.push(url);
            if (output.fileName.endsWith('.css')) {
              stylesheets.push(url);
            }
          }
        }

        if (entryScript === undefined) {
          this.error('c3:pwa-assets could not locate the client entry chunk');
        }

        stylesheets.sort();
        const precacheUrls = [
          ...new Set([OFFLINE_SHELL_PATH, ...STATIC_PUBLIC_ASSETS, ...builtAssets]),
        ].toSorted();

        const shellHtml = renderOfflineShellHtml({ entryScript, stylesheets });
        const digest = createHash('sha256')
          .update(JSON.stringify(precacheUrls))
          .update(shellHtml)
          .digest('hex')
          .slice(0, 12);
        const cacheName = `${STATIC_CACHE_PREFIX}${digest}`;
        const swSource = renderServiceWorker({ cacheName, precacheUrls });

        this.emitFile({
          type: 'asset',
          fileName: OFFLINE_SHELL_PATH.slice(1),
          source: shellHtml,
        });
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: swSource,
        });
      },
    },
  };
}
