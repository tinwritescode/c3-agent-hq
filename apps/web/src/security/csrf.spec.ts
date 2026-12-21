import { expect, test } from 'vitest';

import { csrfMiddleware } from '../start';

async function runCsrf(options: {
  readonly handlerType: 'serverFn' | 'router';
  readonly headers?: Record<string, string>;
}): Promise<Response> {
  const server = csrfMiddleware.options.server;
  if (server === undefined) {
    throw new Error('csrfMiddleware has no server handler');
  }
  const request = new Request('http://web.test/_serverFn/signIn', {
    method: 'POST',
    headers: options.headers ?? {},
  });
  const ok = new Response('ok', { status: 200 });
  const next: Parameters<typeof server>[0]['next'] = () =>
    Promise.resolve({
      request,
      pathname: '/_serverFn/signIn',
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- RequestServerNextFn uses a conditional generic context type that cannot be constructed in a stub
      context: undefined as never,
      response: ok,
    });
  const result = await server({
    request,
    pathname: '/_serverFn/signIn',
    context: undefined,
    handlerType: options.handlerType,
    next,
  });
  return result instanceof Response ? result : result.response;
}

test('rejects a cross-site POST to a server function with 403', async () => {
  const response = await runCsrf({
    handlerType: 'serverFn',
    headers: {
      Origin: 'https://evil.example',
      'Sec-Fetch-Site': 'cross-site',
    },
  });
  expect(response.status).toBe(403);
});

test('allows a same-origin POST to a server function', async () => {
  const response = await runCsrf({
    handlerType: 'serverFn',
    headers: {
      Origin: 'http://web.test',
      'Sec-Fetch-Site': 'same-origin',
    },
  });
  expect(response.status).toBe(200);
});

test('does not block regular page requests', async () => {
  const response = await runCsrf({
    handlerType: 'router',
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  expect(response.status).toBe(200);
});
