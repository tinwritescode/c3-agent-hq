import { defineConfig, devices } from '@playwright/test';

import { isCi, runsOnCompose } from './src/env/env';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;

export default defineConfig({
  testDir: './src',
  // Each needs its own build: Docker images, or the output for Vercel.
  testIgnore: runsOnCompose() ? 'vercel/**' : 'compose/**',
  // Boots the stack once for all tests; see src/stack.
  globalSetup: './src/global-setup.ts',
  // Tests share the stack and nothing else: each signs in as its own Owner.
  fullyParallel: true,
  workers: 2,
  // Room for two slow CI cores.
  timeout: 30 * SECOND_MS,
  expect: { timeout: 10 * SECOND_MS },
  // The compose stack builds its images first.
  globalTimeout: (runsOnCompose() ? 20 : 10) * MINUTE_MS,
  forbidOnly: isCi(),
  // A flaky test is a bug here or in the app, so it fails instead of passing the second time.
  retries: 0,
  reporter: isCi() ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    actionTimeout: 10 * SECOND_MS,
    navigationTimeout: 20 * SECOND_MS,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
