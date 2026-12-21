import { handleListNotes, handleUpdateNote, problemResponse } from '@c3/api-contract/msw';
import { updateNoteMutation } from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { API_URL, aNote, aNotePage, renderWithApi, test } from '@c3/web-data-access/testing';
import { close, flush } from '@sentry/react';
import { useMutation } from '@tanstack/react-query';
import { HttpResponse } from 'msw';
import { afterEach, expect, vi } from 'vitest';

import { type PublicEnv, publicEnvSchema } from '../env/schema';
import { createFakeSentry } from '../testing/fake-sentry';
import { renderApp } from '../testing/render-app';

import { observeBrowser, reportInBrowser } from './browser';

const env: PublicEnv = publicEnvSchema.parse({
  PUBLIC_API_URL: API_URL,
  PUBLIC_SENTRY_DSN: 'http://public@sentry.invalid/1',
  PUBLIC_SENTRY_ENVIRONMENT: 'test',
  PUBLIC_SENTRY_TRACES_SAMPLE_RATE: 1,
});
const unavailable = { title: 'Service Unavailable', status: 503, detail: 'secret-detail' } as const;
const preconditionRequired = {
  title: 'Precondition Required',
  status: 428,
  detail: 'secret-detail',
} as const;

afterEach(async () => {
  vi.restoreAllMocks();
  await close(1000);
});

/** Opens /notes the way the app does, with Sentry's network replaced. */
async function openNotes(overrides: Partial<PublicEnv> = {}) {
  const sentry = createFakeSentry();
  const screen = await renderApp('/notes', {
    reportError: reportInBrowser,
    onRouter: (router) => {
      observeBrowser({ env: { ...env, ...overrides }, router, transport: sentry.transport });
    },
  });
  return { sentry, screen };
}

const requestIds = (sentry: ReturnType<typeof createFakeSentry>): unknown[] =>
  sentry.errors().map(({ tags }) => tags?.['request_id']);

test('a failed request is one error with the id the API logged', async ({ api }) => {
  api.use(handleListNotes(() => problemResponse(unavailable, { 'X-Request-Id': 'req-503' })));
  const { sentry, screen } = await openNotes();
  await expect.element(screen.getByRole('alert')).toBeVisible();
  await expect.poll(() => requestIds(sentry)).toEqual(['req-503']);
  expect(sentry.errors()[0]?.tags).toMatchObject({ api_failure: 'server' });
});

function SaveWithoutIfMatch() {
  const { mutate } = useMutation(updateNoteMutation({ client: useApiClient() }));
  return (
    <button
      type="button"
      onClick={() => {
        mutate({ path: { id: crypto.randomUUID() }, body: { title: 'secret-title' } });
      }}
    >
      Save
    </button>
  );
}

test('a 428 is reported as a bug of this app, without the Note', async ({ api }) => {
  api.use(
    handleListNotes({ body: aNotePage([]) }),
    handleUpdateNote(() => problemResponse(preconditionRequired, { 'X-Request-Id': 'req-428' })),
  );
  const { sentry } = await openNotes();
  const screen = await renderWithApi(<SaveWithoutIfMatch />, { reportError: reportInBrowser });
  await screen.getByRole('button', { name: 'Save' }).click();

  await expect.poll(() => requestIds(sentry)).toEqual(['req-428']);
  expect(sentry.errors()[0]).toMatchObject({
    exception: { values: [{ value: 'the request failed: precondition-required' }] },
    tags: { api_failure: 'precondition-required' },
  });
  expect(sentry.text()).not.toMatch(/secret-|test-token/);
});

test('an error thrown before the SDK has loaded is not lost', async ({ api }) => {
  api.use(handleListNotes({ body: aNotePage([]) }));
  const { sentry } = await openNotes();
  // As an `error` event, because an uncaught error would fail this test.
  const error = new TypeError('x is undefined');
  window.dispatchEvent(new ErrorEvent('error', { error, message: error.message }));
  await expect
    .poll(() => sentry.errors().flatMap(({ exception }) => exception.values))
    .toMatchObject([{ type: 'TypeError', value: 'x is undefined' }]);
});

test('sends Web Vitals and names the page by its route', async ({ api }) => {
  api.use(handleListNotes({ body: aNotePage([aNote({ title: 'Groceries' })]) }));
  const { sentry, screen } = await openNotes();
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
  await expect
    .poll(async () => {
      await flush(1000);
      return sentry.spans().map(({ name }) => name);
    })
    .toEqual(expect.arrayContaining(['/notes/', 'Largest contentful paint']));
});

test('sends nothing without a DSN', async ({ api }) => {
  api.use(handleListNotes(() => problemResponse(unavailable)));
  const { sentry, screen } = await openNotes({ PUBLIC_SENTRY_DSN: '' });
  await expect.element(screen.getByRole('alert')).toBeVisible();
  reportInBrowser(new Error('not for Sentry'));
  await flush(500);
  expect(sentry.text()).toBe('');
});

/** Slow enough for the browser to measure the click as an interaction. */
function busyWait(): void {
  const end = performance.now() + 60;
  while (performance.now() < end);
}

test('a measured element is not named by its label, which can be a Note title', async ({ api }) => {
  api.use(handleListNotes({ body: aNotePage([]) }));
  const { sentry } = await openNotes();
  // The first report proves the SDK is listening before the click.
  reportInBrowser(new Error('ready'));
  await expect.poll(() => sentry.errors()).toHaveLength(1);
  const screen = await renderWithApi(
    <button type="button" aria-label='Delete "secret-title"] now' onClick={busyWait}>
      x
    </button>,
  );
  await screen.getByRole('button', { name: /Delete/ }).click();
  // The browser hands over the measurement a moment later; it is final when the tab is hidden.
  await new Promise((resolve) => {
    setTimeout(resolve, 200);
  });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  await expect
    .poll(async () => {
      await flush(1000);
      return sentry.spans().map(({ name }) => name);
    })
    .toEqual(expect.arrayContaining(['Click', 'Layout shift']));
  expect(sentry.text()).not.toContain('secret-title');
});

test('never sends a token, a Note or what the Owner searched for', async ({ api }) => {
  api.use(
    handleListNotes({
      body: aNotePage([aNote({ title: 'secret-title', body: 'secret-body' })]),
    }),
  );
  history.replaceState(history.state, '', '?q=secret-search#secret-hash');
  const { sentry, screen } = await openNotes();
  await expect.element(screen.getByRole('heading', { name: 'secret-title' })).toBeVisible();

  api.use(handleListNotes(() => HttpResponse.error()));
  reportInBrowser(new Error('look at this'));
  await expect.poll(() => sentry.errors()).toHaveLength(1);
  await expect
    .poll(async () => {
      await flush(1000);
      return sentry.spans().map(({ name }) => name);
    })
    .toContain('/notes/');
  expect(sentry.text()).not.toMatch(/secret-|test-token/);
});
