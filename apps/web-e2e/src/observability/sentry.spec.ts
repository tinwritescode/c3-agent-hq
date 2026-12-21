import { z } from 'zod';

import { expect, seedNotes, test } from '../harness';
import { startApi } from '../stack/api';
import { freePort } from '../stack/free-port';
import { startFakeSentry } from '../stack/sentry';
import { startWeb } from '../stack/web';

const everything = '1';

const spanContainerSchema = z.object({
  items: z.array(z.object({ name: z.string(), trace_id: z.string() })),
});

/** The trace ids of the spans with this name, in the spans the browser and the API sent. */
function traceIdsOf(received: string, spanName: string): string[] {
  return received
    .split('\n')
    .flatMap((line) => {
      if (!line.startsWith('{')) {
        return [];
      }
      const parsed = spanContainerSchema.safeParse(JSON.parse(line));
      return parsed.success ? parsed.data.items : [];
    })
    .filter((span) => span.name.startsWith(spanName))
    .map((span) => span.trace_id);
}

test('Sentry gets the failure with its request id, then one trace from the browser to the database', async ({
  openDevice,
  owner,
  stack,
}) => {
  await seedNotes(owner, [{ title: 'zq-title', body: 'zq-body zq-search' }]);
  const sentry = await startFakeSentry();
  const port = await freePort();
  const web = await startWeb({
    apiUrl: `http://127.0.0.1:${port}`,
    jwtSecret: stack.jwtSecret,
    env: { PUBLIC_SENTRY_DSN: sentry.dsn, PUBLIC_SENTRY_TRACES_SAMPLE_RATE: everything },
    name: 'web-sentry',
  });
  try {
    const page = await openDevice({ baseURL: web.address });
    // The API is not up yet, so rendering on the server fails.
    await page.goto('/notes?q=zq-search');
    const requestId = (await page.getByText(/^Request id: /).textContent())?.split(': ')[1];
    await expect.poll(sentry.received).toContain(`"request_id":"${requestId}"`);

    // The browser's SDK loads when the page is idle; the page load is the first thing it sends.
    await expect.poll(() => traceIdsOf(sentry.received(), '/notes/')).not.toEqual([]);

    const api = await startApi({
      ...stack,
      port,
      env: { SENTRY_DSN: sentry.dsn, SENTRY_TRACES_SAMPLE_RATE: everything },
      name: 'api-sentry',
    });
    try {
      const listRequest = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === '/api/v1/notes' && request.method() === 'GET',
      );
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByText('zq-title')).toBeVisible();

      const traceId = (await listRequest).headers()['sentry-trace']?.split('-')[0];
      expect(traceId).toBeDefined();
      await expect
        .poll(() => traceIdsOf(sentry.received(), 'GET /api/v1/notes'))
        .toContain(traceId);
      await expect.poll(() => traceIdsOf(sentry.received(), 'SELECT notes')).toContain(traceId);
    } finally {
      // Stopping flushes, so what follows sees everything.
      await api.stop();
    }
    await page.close({ runBeforeUnload: true });

    expect(sentry.received()).not.toMatch(/zq-/);
    expect(sentry.received()).not.toContain(owner.token);
  } finally {
    await web.stop();
    await sentry.stop();
  }
});

test('without a DSN the page talks to the web app and the API only', async ({ page, stack }) => {
  const origins = new Set<string>();
  page.on('request', (request) => origins.add(new URL(request.url()).origin));
  await page.goto('/notes');
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  // The SDK would load once the page is idle.
  await page.waitForLoadState('load');
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestIdleCallback(resolve, { timeout: 5000 });
      }),
  );

  expect([stack.webUrl, stack.apiUrl]).toEqual(expect.arrayContaining([...origins]));
  expect(await page.evaluate(() => '__SENTRY__' in globalThis)).toBe(false);
});
