import { messagesPlugin } from '@c3/web-i18n/vite';
import { bundleReport } from '@c3/web-util/bundle-report';
import { browserTargets, reactPlugins } from '@c3/web-util/vite';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import { nitro } from 'nitro/vite';
import { defineConfig, type Plugin } from 'vite';

import { pwaAssets } from './src/offline/pwa-vite-plugin.ts';
import { SECURITY_HEADERS } from './src/security/headers.ts';

/**
 * Turns off the parsers Zod compiles with `new Function`. The Content Security Policy blocks them,
 * and the probe alone is reported as a violation. Zod reads the setting when a schema is created, so
 * a `z.config()` in our own code would depend on which module the browser runs first.
 */
const zodCore = {
  name: 'c3:zod-core',
  transform: {
    filter: { id: /\/zod\/v4\/core\/core\.js$/ },
    handler: (code: string) => `${code}\nconfig({ jitless: true });`,
  },
};

const zodWithoutEval: Plugin = {
  name: 'c3:zod-without-eval',
  applyToEnvironment: ({ name }) => name === 'client',
  // The dev server bundles dependencies first, with plugins of its own.
  config: () => ({ optimizeDeps: { rolldownOptions: { plugins: [zodCore] } } }),
  transform: zodCore.transform,
};

export default defineConfig({
  // The server runs on Node, which needs none of this.
  environments: { client: { build: { target: browserTargets(import.meta.dirname) } } },
  plugins: [
    tailwindcss(),
    messagesPlugin(),
    zodWithoutEval,
    // Relative to src/. The route tree is generated, so it is never committed.
    tanstackStart({ router: { generatedRouteTree: 'generated/route-tree.gen.ts' } }),
    nitro({
      plugins: ['./nitro/validate-env.ts', './nitro/observability.ts'],
      routeRules: {
        '/**': { headers: SECURITY_HEADERS },
        '/sw.js': { headers: { ...SECURITY_HEADERS, 'Cache-Control': 'no-cache' } },
      },
      // Next to the API and its database; see the root vercel.json.
      vercel: { functions: { regions: ['sin1'] } },
    }),
    // After Start, whose compiler must see the source first.
    reactPlugins(),
    pwaAssets(),
    bundleReport('dist/bundle-report.json'),
  ],
});
