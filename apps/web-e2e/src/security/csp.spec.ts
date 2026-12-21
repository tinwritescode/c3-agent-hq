import type { Page } from '@playwright/test';

import { expect, test } from '../harness';

/** The usual attack: HTML with an inline handler, from a value the page did not escape. */
async function injectHandler(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<img src="/favicon.svg" onload="document.title = 'hacked'">`,
    );
  });
}

test('an injected inline handler does not run, and the harness reports it', async ({
  page,
  cspViolations,
}) => {
  await page.goto('/notes');
  await injectHandler(page);

  await expect.poll(() => cspViolations).toContainEqual(expect.stringContaining('script-src'));
  await expect(page).toHaveTitle('Notes · C3');
  cspViolations.length = 0;
});

test('every script on the page carries a nonce that is new for each response', async ({
  page,
  request,
}) => {
  const nonces: string[] = [];
  const checks = [
    () => page.request.get('/notes'),
    () => page.request.get('/notes'),
    () => page.request.get('/nope'),
    () => request.get('/sign-in'),
  ];
  for (const fetchPage of checks) {
    const response = await fetchPage();
    const policy = response.headers()['content-security-policy'];
    const nonce = /script-src 'nonce-([^']{20,})' 'strict-dynamic';/.exec(policy ?? '')?.[1] ?? '';
    const scripts = (await response.text()).match(/<script\b[^>]*>/g) ?? [];

    expect(policy).not.toContain('unsafe');
    expect(scripts.length).toBeGreaterThan(0);
    expect(scripts.filter((tag) => !tag.includes(` nonce="${nonce}"`))).toEqual([]);
    nonces.push(nonce);
  }
  expect(new Set(nonces).size).toBe(nonces.length);
});

test('the harness also sees a page without JavaScript', async ({ openDevice, cspViolations }) => {
  const page = await openDevice({ javaScriptEnabled: false });
  await page.goto('/notes');
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<p style="color: red">Injected</p>');
  });

  await expect.poll(() => cspViolations).toContainEqual(expect.stringContaining('style-src'));
  cspViolations.length = 0;
});

test.describe('a test that does not look at violations', () => {
  test.fail(true, 'the harness must fail these');

  test('fails when its page has one', async ({ page }) => {
    await page.goto('/notes');
    await injectHandler(page);
  });

  test('fails when its second device has one', async ({ openDevice }) => {
    const page = await openDevice();
    await page.goto('/notes');
    await injectHandler(page);
  });
});
