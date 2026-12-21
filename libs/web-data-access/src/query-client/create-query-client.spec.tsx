import { handleListNotes, handleUpdateNote, problemResponse } from '@c3/api-contract/msw';
import { listNotesOptions, updateNoteMutation } from '@c3/api-contract/react-query';
import { useMutation, useQuery } from '@tanstack/react-query';
import { HttpResponse } from 'msw';
import { afterEach, expect, vi } from 'vitest';

import { useApiClient } from '../api-client';
import { apiFailure } from '../errors';
import { aNote, aNotePage, renderWithApi, test } from '../testing';

const detail = 'what the API said';
const PROBLEMS = {
  400: { title: 'Bad Request', status: 400, detail },
  401: { title: 'Unauthorized', status: 401, detail },
  404: { title: 'Not Found', status: 404, detail },
  409: { title: 'Conflict', status: 409, detail },
  412: { title: 'Precondition Failed', status: 412, detail },
  413: { title: 'Content Too Large', status: 413, detail },
  422: { title: 'Unprocessable Entity', status: 422, detail },
  428: { title: 'Precondition Required', status: 428, detail },
  429: { title: 'Too Many Requests', status: 429, detail },
  500: { title: 'Internal Server Error', status: 500, detail },
  503: { title: 'Service Unavailable', status: 503, detail },
} as const;

function Titles() {
  const { data, error } = useQuery(listNotesOptions({ client: useApiClient() }));
  if (error) {
    return <p>failed: {apiFailure(error)?.kind}</p>;
  }
  return <p>{data?.items.map(({ title }) => title).join(', ')}</p>;
}

const unavailable = () => problemResponse(PROBLEMS[503]);
const offline = () => HttpResponse.error();
const groceries = () => HttpResponse.json(aNotePage([aNote({ title: 'Groceries' })]));

const returnToTab = () => document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));

/** An API that gives these answers in turn, then the Notes. */
function answersFirst(...answers: ReadonlyArray<() => Response>) {
  const queue = [...answers];
  return handleListNotes(() => (queue.shift() ?? groceries)());
}

afterEach(() => {
  vi.useRealTimers();
});

test.for([
  ['a 500', () => problemResponse(PROBLEMS[500])],
  ['a 503', unavailable],
  ['no answer', offline],
  ['a 408', () => HttpResponse.text('Request Timeout', { status: 408 })],
] as const)('recovers when %s happens three times', async ([, answer], { api }) => {
  api.use(answersFirst(answer, answer, answer));
  const screen = await renderWithApi(<Titles />);
  await expect.element(screen.getByText('Groceries')).toBeVisible();
});

test.for([
  ['a 503', unavailable, 'server'],
  ['offline network errors', offline, 'network'],
] as const)('gives up after the third retry on %s', async ([, answer, kind], { api }) => {
  api.use(answersFirst(answer, answer, answer, answer));
  const screen = await renderWithApi(<Titles />);
  await expect.element(screen.getByText(`failed: ${kind}`)).toBeVisible();
});

test('never retries 4xx responses other than 408 and 429', async ({ api }) => {
  const nonRetryable: ReadonlyArray<readonly [() => Response, string]> = [
    [() => problemResponse(PROBLEMS[400]), 'rejected'],
    [() => problemResponse(PROBLEMS[401]), 'unauthorized'],
    [() => HttpResponse.text('Forbidden', { status: 403 }), 'forbidden'],
    [() => problemResponse(PROBLEMS[404]), 'not-found'],
    [() => problemResponse(PROBLEMS[409]), 'conflict'],
    [() => problemResponse(PROBLEMS[412]), 'conflict'],
    [() => problemResponse(PROBLEMS[413]), 'rejected'],
    [() => HttpResponse.text('Unsupported Media Type', { status: 415 }), 'rejected'],
    [() => problemResponse(PROBLEMS[422]), 'invalid'],
    [() => problemResponse(PROBLEMS[428]), 'precondition-required'],
  ];

  for (const [answer, expectedKind] of nonRetryable) {
    api.use(answersFirst(answer));
    const screen = await renderWithApi(<Titles />);
    await expect.element(screen.getByText(`failed: ${expectedKind}`)).toBeVisible();
    await screen.unmount();
  }
});

test('reports a query once, after the last retry, with the id the API logged', async ({ api }) => {
  const reported: unknown[] = [];
  api.use(handleListNotes(() => problemResponse(PROBLEMS[503], { 'X-Request-Id': 'req-503' })));
  const screen = await renderWithApi(<Titles />, { reportError: (error) => reported.push(error) });
  await expect.element(screen.getByText('failed: server')).toBeVisible();
  expect(reported.map((error) => apiFailure(error)?.requestId)).toEqual(['req-503']);
});

test('does not report what an Owner can cause', async ({ api }) => {
  const reported: unknown[] = [];
  api.use(answersFirst(() => problemResponse(PROBLEMS[404])));
  const screen = await renderWithApi(<Titles />, { reportError: (error) => reported.push(error) });
  await expect.element(screen.getByText('failed: not-found')).toBeVisible();
  expect(reported).toEqual([]);
});

function Save() {
  const { mutate, error } = useMutation(updateNoteMutation({ client: useApiClient() }));
  const forgetIfMatch = () => {
    mutate({ path: { id: crypto.randomUUID() }, body: { title: 'New' } });
  };
  return (
    <button type="button" onClick={forgetIfMatch}>
      {error ? `failed: ${apiFailure(error)?.kind}` : 'Save'}
    </button>
  );
}

test('reports a 428, because it means this app forgot If-Match', async ({ api }) => {
  const reported: unknown[] = [];
  api.use(handleUpdateNote(() => problemResponse(PROBLEMS[428], { 'X-Request-Id': 'req-428' })));
  const screen = await renderWithApi(<Save />, { reportError: (error) => reported.push(error) });
  await screen.getByRole('button').click();
  await expect.element(screen.getByText('failed: precondition-required')).toBeVisible();
  expect(reported.map((error) => apiFailure(error))).toMatchObject([
    { kind: 'precondition-required', requestId: 'req-428' },
  ]);
});

test('notifies onUnauthorized on a 401 without retrying', async ({ api }) => {
  const onUnauthorized = vi.fn<() => void>();
  api.use(answersFirst(() => problemResponse(PROBLEMS[401])));
  const screen = await renderWithApi(<Titles />, { onUnauthorized });
  await expect.element(screen.getByText('failed: unauthorized')).toBeVisible();
  expect(onUnauthorized).toHaveBeenCalledTimes(1);
});

test('waits as long as a 429 asks for', async ({ api }) => {
  api.use(answersFirst(() => problemResponse(PROBLEMS[429], { 'Retry-After': '1' })));
  const start = performance.now();
  const screen = await renderWithApi(<Titles />, { retryDelay: 'real' });
  await expect.element(screen.getByText('Groceries')).toBeVisible();
  expect(performance.now() - start).toBeGreaterThanOrEqual(1000);
});

test('asks again when the Owner returns to the tab after 30 seconds, not before', async ({
  api,
}) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  api.use(answersFirst(groceries, () => HttpResponse.json(aNotePage([aNote({ title: 'New' })]))));
  const screen = await renderWithApi(<Titles />);
  await expect.element(screen.getByText('Groceries')).toBeVisible();

  vi.setSystemTime(Date.now() + 29_000);
  returnToTab();
  await new Promise((resolve) => {
    setTimeout(resolve, 200);
  });
  await expect.element(screen.getByText('Groceries')).toBeVisible();

  vi.setSystemTime(Date.now() + 2000);
  returnToTab();
  await expect.element(screen.getByText('New')).toBeVisible();
});
