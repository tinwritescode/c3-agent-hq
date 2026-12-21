import {
  type BrowserContext,
  type BrowserContextOptions,
  expect,
  type Page,
  test as base,
} from '@playwright/test';

import { runningStack, type StackInfo } from '../env/env';

import { type CspViolations, watchCspViolations } from './csp-violations';
import { createOwner, type Owner, signIn } from './owner';

interface Fixtures {
  /** The running API, web app and database. */
  readonly stack: StackInfo;
  /** This test's own Owner. `page` is signed in as them. */
  readonly owner: Owner;
  /** Another Owner, for a test about who may see what. */
  readonly otherOwner: Owner;
  /**
   * Opens a page in a browser context of its own, signed in as this test's Owner: a second device.
   * Pass `owner: null` for a visitor who has no token yet.
   */
  readonly openDevice: (options?: DeviceOptions) => Promise<Page>;
  /**
   * What the Content Security Policy blocked so far, on every page of the test. The test fails if
   * anything is left at its end, so only a test about the policy takes this fixture and empties it.
   */
  readonly cspViolations: CspViolations;
}

interface DeviceOptions extends BrowserContextOptions {
  readonly owner?: Owner | null;
}

export { expect } from '@playwright/test';

// Playwright calls the second argument `use`; React's lint rules take that name for the hook.
export const test = base.extend<Fixtures>({
  // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright reads which fixtures this one needs
  stack: async ({}, provide) => {
    await provide(runningStack());
  },
  baseURL: async ({ stack }, provide) => {
    await provide(stack.webUrl);
  },
  owner: async ({ stack }, provide) => {
    await provide(await createOwner(stack));
  },
  otherOwner: async ({ stack }, provide) => {
    await provide(await createOwner(stack));
  },
  // oxlint-disable-next-line eslint/no-empty-pattern -- Playwright reads which fixtures this one needs
  cspViolations: async ({}, provide) => {
    const violations: CspViolations = [];
    await provide(violations);
    expect(violations, 'the Content Security Policy blocked something').toEqual([]);
  },
  context: async ({ context, cspViolations, owner, stack }, provide) => {
    const settle = await watchCspViolations(context, cspViolations);
    await signIn(context, owner, stack.webUrl);
    await provide(context);
    await settle();
  },
  openDevice: async ({ browser, cspViolations, owner: testOwner, stack }, provide) => {
    const contexts: BrowserContext[] = [];
    const settles: Array<() => Promise<void>> = [];
    await provide(async ({ owner = testOwner, baseURL = stack.webUrl, ...options } = {}) => {
      const context = await browser.newContext({ baseURL, ...options });
      contexts.push(context);
      settles.push(await watchCspViolations(context, cspViolations));
      if (owner !== null) {
        await signIn(context, owner, baseURL);
      }
      return context.newPage();
    });
    await Promise.all(settles.map((settle) => settle()));
    await Promise.all(contexts.map((context) => context.close()));
  },
});
