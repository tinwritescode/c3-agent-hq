import { handleListNotes, problemResponse } from '@c3/api-contract/msw';
import { aNote, aNotePage, test } from '@c3/web-data-access/testing';
import { HttpResponse } from 'msw';
import { expect } from 'vitest';

import { renderApp } from '../testing/render-app';

const unavailable = { title: 'Service Unavailable', status: 503, detail: 'no database' } as const;
const rateLimited = {
  title: 'Too Many Requests',
  status: 429,
  detail: 'rate limit exceeded; retry shortly',
} as const;
const forbidden = { title: 'Forbidden', status: 403, detail: 'policy denied' } as const;
const unauthorized = { title: 'Unauthorized', status: 401, detail: 'token expired' } as const;
const groceries = aNotePage([aNote({ title: 'Groceries' })]);

const transientUnavailable = () =>
  problemResponse(unavailable, { 'X-Request-Id': 'req-transient' });
const persistentUnavailable = () => problemResponse(unavailable, { 'X-Request-Id': 'req-503' });
const offline = () => HttpResponse.error();
const throttledEn = () =>
  problemResponse(rateLimited, { 'Retry-After': '2', 'X-Request-Id': 'req-429' });
const throttledVi = () =>
  problemResponse(rateLimited, { 'Retry-After': '2', 'X-Request-Id': 'req-vi-429' });

/** Returns `answers` in order, then succeeds with `groceries`. */
function answersFirst(...answers: ReadonlyArray<() => Response>) {
  const queue = [...answers];
  return handleListNotes(() => (queue.shift() ?? (() => HttpResponse.json(groceries)))());
}

function forbiddenResponse(headers?: Record<string, string>) {
  return HttpResponse.json(forbidden, {
    status: 403,
    headers: { 'Content-Type': 'application/problem+json', ...headers },
  });
}

test('a 5xx shows the request id to report, and nothing the API said', async ({ api }) => {
  api.use(handleListNotes(() => problemResponse(unavailable, { 'X-Request-Id': 'req-42' })));
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/went wrong on our side/);
  await expect.element(screen.getByText('Request id: req-42')).toBeVisible();
  await expect.element(screen.getByText('no database')).not.toBeInTheDocument();
});

test('transient 5xx errors recover automatically within 3 retries', async ({ api }) => {
  api.use(answersFirst(transientUnavailable, transientUnavailable, transientUnavailable));
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
});

test('persistent 5xx errors end in the error page with a request id', async ({ api }) => {
  api.use(
    answersFirst(
      persistentUnavailable,
      persistentUnavailable,
      persistentUnavailable,
      persistentUnavailable,
    ),
  );
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/went wrong on our side/);
  await expect.element(screen.getByText('Request id: req-503')).toBeVisible();
  await expect.element(screen.getByText('no database')).not.toBeInTheDocument();

  await screen.getByRole('button', { name: 'Try again' }).click();
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('no answer at all shows the id the request was sent with', async ({ api }) => {
  api.use(handleListNotes(offline));
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/could not reach the server/);
  await expect.element(screen.getByText(/^Request id: [\w-]{36}$/)).toBeVisible();
});

test('transient offline network failures recover within 3 retries', async ({ api }) => {
  api.use(answersFirst(offline, offline, offline));
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
});

test('persistent offline failures end in the error page and recover once back online', async ({
  api,
}) => {
  api.use(answersFirst(offline, offline, offline, offline));
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/could not reach the server/);
  await expect.element(screen.getByText(/^Request id: [\w-]{36}$/)).toBeVisible();

  await screen.getByRole('button', { name: 'Try again' }).click();
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('a 429 shows a countdown from Retry-After and retries automatically', async ({ api }) => {
  // Exhaust the 3 QueryClient retries immediately (retryDelay: 'none') so RouteError handles the 429,
  // then succeed on the automatic retry once the Retry-After countdown finishes.
  api.use(answersFirst(throttledEn, throttledEn, throttledEn, throttledEn));

  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('heading', { name: 'Too many requests' })).toBeVisible();
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/Trying again in 2s…/);
  await expect.element(screen.getByRole('button', { name: 'Try again in 2s' })).toBeDisabled();
  await expect.element(screen.getByText('Request id: req-429')).toBeVisible();
  await expect
    .element(screen.getByText('rate limit exceeded; retry shortly'))
    .not.toBeInTheDocument();

  await expect.element(screen.getByRole('alert')).toMatchTextContent(/Trying again in 1s…/);
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('a 429 countdown renders in Vietnamese on /vi/notes and retries automatically', async ({
  api,
}) => {
  api.use(answersFirst(throttledVi, throttledVi, throttledVi, throttledVi));

  const screen = await renderApp('/vi/notes');
  await expect.element(screen.getByRole('heading', { name: 'Quá nhiều yêu cầu' })).toBeVisible();
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/Đang thử lại sau 2 giây…/);
  await expect.element(screen.getByRole('button', { name: 'Thử lại sau 2 giây' })).toBeDisabled();
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('"Try again" says it is trying, then shows the page', async ({ api }) => {
  api.use(handleListNotes(() => problemResponse(unavailable)));
  const screen = await renderApp('/notes');
  const button = screen.getByRole('button', { name: 'Try again' });
  await expect.element(button).toBeEnabled();

  const answer = Promise.withResolvers<Response>();
  api.use(handleListNotes(() => answer.promise));
  await button.click();
  await expect.element(screen.getByRole('button', { name: 'Trying again…' })).toBeDisabled();

  answer.resolve(HttpResponse.json(groceries));
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('a 403 shows the forbidden page instead of a retry button', async ({ api }) => {
  api.use(handleListNotes(() => forbiddenResponse({ 'X-Request-Id': 'req-403' })));
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('heading', { name: 'Access denied' })).toBeVisible();
  await expect
    .element(screen.getByText('You do not have permission to view this page.'))
    .toBeVisible();
  await expect.element(screen.getByText('Request id: req-403')).toBeVisible();
  await expect.element(screen.getByText('policy denied')).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole('link', { name: 'Go to your Notes' }))
    .toHaveAttribute('href', '/notes');
  await expect.element(screen.getByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
});

test('a 403 is told in Vietnamese', async ({ api }) => {
  api.use(handleListNotes(() => forbiddenResponse()));
  const screen = await renderApp('/vi/notes');
  await expect
    .element(screen.getByRole('heading', { name: 'Không có quyền truy cập' }))
    .toBeVisible();
  await expect
    .element(screen.getByRole('link', { name: 'Về trang ghi chú' }))
    .toHaveAttribute('href', '/vi/notes');
});

test('a 401 redirects to sign in and returns after signing in again', async ({ api }) => {
  api.use(handleListNotes(() => problemResponse(unauthorized)));
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();

  api.use(handleListNotes({ body: groceries }));
  await screen.getByRole('button', { name: 'Sign in' }).click();
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});
