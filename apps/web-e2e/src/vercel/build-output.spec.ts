import { expect, seedNotes, test } from '../harness';
import { startWeb } from '../stack/web';

test('the output for Vercel renders the Notes on the server and starts in the browser', async ({
  openDevice,
  owner,
  stack,
}) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  const web = await startWeb({
    apiUrl: stack.apiUrl,
    jwtSecret: stack.jwtSecret,
    name: 'web-vercel',
    build: 'vercel',
  });
  try {
    const page = await openDevice({ baseURL: web.address });
    const failed: string[] = [];
    page.on('response', (response) => {
      if (!response.ok()) {
        failed.push(response.url());
      }
    });
    await page.clock.install();

    const response = await page.goto('/notes', { waitUntil: 'load' });
    expect(await response?.text()).toContain('Groceries');
    await expect(page.getByText('Groceries')).toBeVisible();

    // Only a page whose scripts run refetches the list.
    await seedNotes(owner, [{ title: 'Written on another device' }]);
    await page.clock.fastForward('00:31');
    await page.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    );
    await expect(page.getByText('Written on another device')).toBeVisible();
    expect(failed).toEqual([]);
  } finally {
    await web.stop();
  }
});
