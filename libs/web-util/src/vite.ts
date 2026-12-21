import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';

import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { playwright } from '@vitest/browser-playwright';
import browserslist from 'browserslist';
import type { Plugin, PluginOption } from 'vite';
import { defineConfig, type ViteUserConfig } from 'vitest/config';

// Node loads this file itself, by stripping its types: keep it to one file with erasable syntax.

/** React with React Compiler. In an app, list it after `tanstackStart()`. */
export function reactPlugins(): PluginOption[] {
  // Babel, because the compiler's Rust port is still experimental.
  return [react(), babel({ presets: [reactCompilerPreset()] })];
}

/** browserslist's names for the browsers Vite can build for. */
const VITE_BROWSERS: Readonly<Record<string, string>> = {
  chrome: 'chrome',
  edge: 'edge',
  firefox: 'firefox',
  safari: 'safari',
  ios_saf: 'ios',
  opera: 'opera',
};

/** browserslist knows only their newest version. Their engine is Chrome's and Firefox's. */
const SAME_AS_DESKTOP: ReadonlySet<string> = new Set(['and_chr', 'and_ff']);

/** The `build.target` for the browsers in the `browserslist` of the project's package.json. */
export function browserTargets(projectDir: string): string[] {
  const queries = browserslist.loadConfig({ path: projectDir });
  if (queries === undefined) {
    throw new Error(`No browserslist in ${projectDir}/package.json`);
  }
  const oldest = new Map<string, number>();
  for (const entry of browserslist(queries)) {
    // "chrome 125", or "ios_saf 17.5-17.7" for a range.
    const [name = '', version = ''] = entry.split(' ');
    if (!SAME_AS_DESKTOP.has(name)) {
      const browser = VITE_BROWSERS[name];
      if (browser === undefined) {
        throw new Error(`Vite cannot build for ${entry}. Change browserslist in package.json.`);
      }
      const current = Number.parseFloat(version);
      oldest.set(browser, Math.min(current, oldest.get(browser) ?? current));
    }
  }
  return [...oldest].map(([browser, version]) => `${browser}${version}`).toSorted();
}

const WORKER_URL = '/mockServiceWorker.js';

/** Serves the service worker of the installed MSW version, so no copy of it is committed. */
function mswWorker(): Plugin {
  const workerFile = createRequire(import.meta.url).resolve('msw/mockServiceWorker.js');
  return {
    name: 'c3:msw-worker',
    configureServer(server) {
      server.middlewares.use(WORKER_URL, (_request, response, next) => {
        response.setHeader('Content-Type', 'text/javascript');
        createReadStream(workerFile).on('error', next).pipe(response);
      });
    },
  };
}

interface WebTestOptions {
  /** Plugins the project needs besides React, such as Tailwind. */
  readonly plugins?: PluginOption[];
  /** Dependencies of the project that Vite would otherwise discover during the run and reload for. */
  readonly optimizeDeps?: string[];
}

/** How long a click or `expect.element` waits: enough for a slow CI core. */
const ACTION_TIMEOUT_MS = 5000;

/** Tests without JSX that still need the browser or MSW's service worker. */
const BROWSER_ONLY = 'src/**/*.browser.spec.ts';

/**
 * The Vitest config of a web project. `*.spec.ts` runs in Node; `*.spec.tsx` and
 * `*.browser.spec.ts` run in headless Chromium, with MSW answering for the API.
 */
export function defineWebTestConfig(options: WebTestOptions = {}): ViteUserConfig {
  return defineConfig({
    plugins: [reactPlugins(), mswWorker(), options.plugins],
    optimizeDeps: {
      include: [
        'react',
        'react-dom/client',
        'react/compiler-runtime',
        'react/jsx-dev-runtime',
        'vitest-browser-react',
        ...(options.optimizeDeps ?? []),
      ],
    },
    test: {
      passWithNoTests: true,
      // Several worktrees test at once: let the system choose the browser server's port.
      api: { port: 0 },
      // One Chromium page each. Nx runs two projects at once, which must fit in 4 GB.
      maxWorkers: 2,
      projects: [
        {
          extends: true,
          test: {
            name: 'node',
            include: ['src/**/*.spec.ts'],
            exclude: [BROWSER_ONLY],
            environment: 'node',
          },
        },
        {
          extends: true,
          test: {
            name: 'browser',
            include: ['src/**/*.spec.tsx', BROWSER_ONLY],
            testTimeout: 15_000,
            // Read only when the provider has an actionTimeout; else a missing element takes until
            // the test times out.
            expect: { poll: { timeout: ACTION_TIMEOUT_MS } },
            browser: {
              enabled: true,
              headless: true,
              provider: playwright({ actionTimeout: ACTION_TIMEOUT_MS }),
              instances: [{ browser: 'chromium' }],
              screenshotFailures: false,
            },
          },
        },
      ],
    },
  });
}
