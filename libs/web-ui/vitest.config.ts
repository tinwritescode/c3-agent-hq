import { join } from 'node:path';

import { defineWebTestConfig } from '@c3/web-util/vite';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

const configDir = join(import.meta.dirname, '.storybook');
const ACTION_TIMEOUT_MS = 5000;

const base = defineWebTestConfig({ plugins: [tailwindcss()] });
const baseProjects = base.test?.projects ?? [];

function storybookProject(theme: 'light' | 'dark') {
  return {
    extends: true as const,
    plugins: [
      storybookTest({
        configDir,
        initialGlobals: { theme },
      }),
    ],
    test: {
      name: `storybook-${theme}`,
      testTimeout: 15_000,
      expect: { poll: { timeout: ACTION_TIMEOUT_MS } },
      browser: {
        enabled: true,
        headless: true,
        provider: playwright({ actionTimeout: ACTION_TIMEOUT_MS }),
        instances: [{ browser: 'chromium' as const }],
        screenshotFailures: false,
      },
    },
  };
}

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    projects: [...baseProjects, storybookProject('light'), storybookProject('dark')],
  },
});
