import { expect, seedNotes, test } from '../harness';
import { startApi } from '../stack/api';
import { freePort } from '../stack/free-port';
import { startWeb } from '../stack/web';

test('with the API down, the Owner sees a request id and can try again', async ({
  openDevice,
  owner,
  stack,
}) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  const port = await freePort();
  const web = await startWeb({
    apiUrl: `http://127.0.0.1:${port}`,
    jwtSecret: stack.jwtSecret,
    name: 'web-api-down',
  });
  try {
    const page = await openDevice({ baseURL: web.address });
    const response = await page.goto('/notes');

    expect(response?.status()).toBe(500);
    await expect(
      page.getByRole('heading', { name: 'We could not reach the server' }),
    ).toBeVisible();
    await expect(page.getByText(/^Request id: [\w-]{36}$/)).toBeVisible();

    const api = await startApi({ ...stack, port, name: 'api-back-up' });
    try {
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByText('Groceries')).toBeVisible();
    } finally {
      await api.stop();
    }
  } finally {
    await web.stop();
  }
});
