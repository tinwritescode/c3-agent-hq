import { createClient, createConfig, listNotes } from '@c3/api-contract';

import { expect, seedNotes, test } from '../harness';
import { startApi } from '../stack/api';
import { startWeb } from '../stack/web';

test('when the API rate-limits an Owner, they see a countdown and the app retries automatically', async ({
  openDevice,
  owner,
  stack,
}) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  const api = await startApi({
    ...stack,
    name: 'api-rate-limited',
    env: { RATE_LIMIT_RPS: '0.5', RATE_LIMIT_BURST: '1' },
  });
  try {
    const web = await startWeb({
      apiUrl: api.address,
      jwtSecret: stack.jwtSecret,
      name: 'web-rate-limited',
    });
    try {
      // Consume the Owner's single burst token so the next request hits a real 429 with Retry-After: 2.
      const client = createClient(createConfig({ baseUrl: api.address, auth: owner.token }));
      const { response } = await listNotes({ client });
      expect(response?.status).toBe(200);

      const page = await openDevice({ baseURL: web.address });
      await page.goto('/notes');

      await expect(page.getByRole('heading', { name: 'Too many requests' })).toBeVisible();
      await expect(page.getByRole('alert')).toContainText(/Trying again in [12]s…/);
      await expect(page.getByText(/^Request id: [\w-]{36}$/)).toBeVisible();

      // Once Retry-After elapses, the error page retries automatically and loads the Notes.
      await expect(page.getByText('Groceries')).toBeVisible({ timeout: 10_000 });
    } finally {
      await web.stop();
    }
  } finally {
    await api.stop();
  }
});
