import { expect, test } from '../harness';

test('a cross-site POST to a server function is rejected with 403', async ({ request }) => {
  const response = await request.post('/_serverFn/any', {
    headers: {
      Origin: 'https://evil.example',
      'Sec-Fetch-Site': 'cross-site',
      'Content-Type': 'application/json',
    },
    data: {},
  });
  expect(response.status()).toBe(403);
});
