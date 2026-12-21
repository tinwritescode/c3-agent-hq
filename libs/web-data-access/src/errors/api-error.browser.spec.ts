import { createNote, listNotes } from '@c3/api-contract';
import { handleCreateNote, handleListNotes, problemResponse } from '@c3/api-contract/msw';
import { HttpResponse } from 'msw';
import { expect } from 'vitest';

import { createApiClient } from '../api-client';
import { API_URL, test } from '../testing';

import { apiFailure } from '.';

const client = createApiClient({
  baseUrl: API_URL,
  accessToken: () => Promise.resolve('test-token'),
});

async function listNotesFailure() {
  const error: unknown = await listNotes({ client, throwOnError: true }).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  return apiFailure(error);
}

const detail = 'what the API said';
const requestId = 'req-1';

test.for([
  [
    { title: 'Bad Request', status: 400 },
    { kind: 'rejected', status: 400 },
  ],
  [{ title: 'Unauthorized', status: 401 }, { kind: 'unauthorized' }],
  [{ title: 'Not Found', status: 404 }, { kind: 'not-found' }],
  [
    { title: 'Conflict', status: 409 },
    { kind: 'conflict', status: 409 },
  ],
  [
    { title: 'Precondition Failed', status: 412 },
    { kind: 'conflict', status: 412 },
  ],
  [
    { title: 'Content Too Large', status: 413 },
    { kind: 'rejected', status: 413 },
  ],
  [{ title: 'Precondition Required', status: 428 }, { kind: 'precondition-required' }],
  [
    { title: 'Internal Server Error', status: 500 },
    { kind: 'server', status: 500 },
  ],
  [
    { title: 'Service Unavailable', status: 503 },
    { kind: 'server', status: 503 },
  ],
] as const)('reads a $0.status problem as $1.kind', async ([problem, failure], { api }) => {
  api.use(
    handleListNotes(() => problemResponse({ ...problem, detail }, { 'X-Request-Id': requestId })),
  );
  expect(await listNotesFailure()).toEqual({ ...failure, detail, requestId });
});

test('names the fields a 422 rejects', async ({ api }) => {
  const field = { location: 'body.title', message: 'must not be empty' };
  const errors = [{ ...field, value: '' }];
  api.use(
    handleCreateNote(() =>
      problemResponse({ title: 'Unprocessable Entity', status: 422, detail, errors }),
    ),
  );
  const { error } = await createNote({ client, body: { title: '' } });
  expect(apiFailure(error)).toMatchObject({ kind: 'invalid', fields: [field] });
});

test.for([
  ['seconds', '7', 7000],
  ['a date', new Date(Date.now() + 60_000).toUTCString(), 60_000],
] as const)('waits as long as a 429 asks for in %s', async ([, retryAfter, wait], { api }) => {
  api.use(
    handleListNotes(() =>
      problemResponse(
        { title: 'Too Many Requests', status: 429, detail },
        { 'Retry-After': retryAfter },
      ),
    ),
  );
  const failure = await listNotesFailure();
  if (failure?.kind !== 'rate-limited') {
    throw new Error(`expected rate-limited, got ${failure?.kind}`);
  }
  // An HTTP date has no milliseconds, and the test takes some.
  expect(failure.retryAfterMs).toBeGreaterThan(wait - 5000);
  expect(failure.retryAfterMs).toBeLessThanOrEqual(wait);
});

test.for([
  ['missing', undefined, 1000],
  ['blank', '   ', 1000],
  ['invalid', 'not-a-date', 1000],
  ['past date', new Date(Date.now() - 10_000).toUTCString(), 0],
] as const)(
  'falls back cleanly when Retry-After is %s',
  async ([, retryAfter, expected], { api }) => {
    api.use(
      handleListNotes(() =>
        problemResponse(
          { title: 'Too Many Requests', status: 429, detail },
          retryAfter === undefined ? {} : { 'Retry-After': retryAfter },
        ),
      ),
    );
    const failure = await listNotesFailure();
    expect(failure).toMatchObject({ kind: 'rate-limited', retryAfterMs: expected });
  },
);

test('reads an HTML error from a proxy as a server failure', async ({ api }) => {
  api.use(handleListNotes(() => HttpResponse.html('<h1>Bad Gateway</h1>', { status: 502 })));
  expect(await listNotesFailure()).toMatchObject({ kind: 'server', status: 502 });
});

test('gives a request that got no answer the id it was sent with', async ({ api }) => {
  let sentId: string | null = null;
  api.use(
    handleListNotes(({ request }) => {
      sentId = request.headers.get('X-Request-Id');
      return HttpResponse.error();
    }),
  );
  const failure = await listNotesFailure();
  expect(sentId).toMatch(/^[\w-]{36}$/);
  expect(failure).toEqual({ kind: 'network', requestId: sentId });
});

test('leaves a cancelled request alone', async ({ api }) => {
  api.use(handleListNotes(() => new Promise<never>(() => undefined)));
  const controller = new AbortController();
  const request = listNotes({ client, signal: controller.signal });
  controller.abort();
  const { error } = await request;
  expect(error).toHaveProperty('name', 'AbortError');
});
