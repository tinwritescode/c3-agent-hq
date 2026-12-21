import { spawn } from 'node:child_process';
import { resolve as resolvePath } from 'node:path';

import { DEV_TOKEN_COOKIE, signDevToken } from '@c3/web-util/dev-token';

import { childProcessBasics } from '../env/env';
import { expect, seedNotes, test } from '../harness';

const WEB_DIR = resolvePath(import.meta.dirname, '../../../web');

test('following a link while signed out returns the Owner to it after signing in', async ({
  openDevice,
  owner,
  otherOwner,
}) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  await seedNotes(otherOwner, [{ title: 'Private note' }]);

  const page = await openDevice({ owner: null });
  await page.goto('/notes?from=shared-link');

  await expect(page).toHaveURL('/sign-in?redirect=%2Fnotes%3Ffrom%3Dshared-link');
  await expect(page.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();

  await page.getByLabel('Owner ID').fill(owner.id);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page).toHaveURL('/notes?from=shared-link');
  await expect(page.getByText('Groceries')).toBeVisible();
  await expect(page.getByText('Private note')).toHaveCount(0);
});

test('following a Vietnamese link while signed out keeps Vietnamese through sign in', async ({
  openDevice,
  owner,
}) => {
  await seedNotes(owner, [{ title: 'Sữa tươi' }]);

  const page = await openDevice({ owner: null });
  await page.goto('/vi/notes?tab=recent');

  await expect(page).toHaveURL('/vi/sign-in?redirect=%2Fnotes%3Ftab%3Drecent');
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  await expect(page.getByRole('heading', { name: 'Đăng nhập vào C3' })).toBeVisible();

  await page.getByLabel('Mã chủ sở hữu').fill(owner.id);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();

  await expect(page).toHaveURL('/vi/notes?tab=recent');
  await expect(page.getByRole('heading', { name: 'Ghi chú', exact: true })).toBeVisible();
  await expect(page.getByText('Sữa tươi')).toBeVisible();
});

test('an expired session sends the Owner back to sign in with a return path', async ({
  page,
  owner,
}) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  await page.clock.install();
  await page.goto('/notes?view=list', { waitUntil: 'load' });
  await expect(page.getByText('Groceries')).toBeVisible();

  await page.context().clearCookies();
  await page.clock.fastForward('00:31');
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );

  await expect(page).toHaveURL('/sign-in?redirect=%2Fnotes%3Fview%3Dlist');
  await expect(page.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();
  await expect(page.getByText('Groceries')).toHaveCount(0);

  await page.getByLabel('Owner ID').fill(owner.id);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/notes?view=list');
  await expect(page.getByText('Groceries')).toBeVisible();
});

test('a tampered or expired cookie on SSR redirects straight to sign in', async ({
  openDevice,
  stack,
}) => {
  const expired = await signDevToken({
    secret: stack.jwtSecret,
    issuer: 'c3-api',
    ownerId: 'expired-owner',
    ttlSeconds: -60,
  });
  const page = await openDevice({ owner: null });
  await page.context().addCookies([{ name: DEV_TOKEN_COOKIE, value: expired, url: stack.webUrl }]);

  const response = await page.request.get('/notes', { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers()['location']).toBe('/sign-in?redirect=%2Fnotes');
});

test('signing out clears the session and prevents returning to Notes', async ({ page, owner }) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  await page.goto('/notes', { waitUntil: 'load' });
  await expect(page.getByText('Groceries')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();

  await page.goto('/notes');
  await expect(page).toHaveURL('/sign-in?redirect=%2Fnotes');
});

test('the built server refuses to start in dev-token mode when APP_ENV is production', async ({
  stack,
}) => {
  const child = spawn('node', ['.output/server/index.mjs'], {
    cwd: WEB_DIR,
    env: {
      ...childProcessBasics(),
      NODE_ENV: 'production',
      APP_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: '0',
      PUBLIC_API_URL: stack.apiUrl,
      AUTH_MODE: 'dev-token',
      JWT_SECRET: stack.jwtSecret,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });

  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });

  expect(code).not.toBe(0);
  expect(output).toContain('AUTH_MODE');
});
