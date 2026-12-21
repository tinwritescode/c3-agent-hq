import { expect, test } from '../harness';

const HEADERS = {
  'strict-transport-security': 'max-age=63072000',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
};

test('pages, redirects, errors and static files all carry the security headers', async ({
  page,
  request,
}) => {
  const html = await (await page.request.get('/notes')).text();
  const script = /\/assets\/[\w.-]+\.js/.exec(html)?.[0] ?? 'no script on the page';

  const signedInExpected = [
    ['/notes', 200],
    ['/', 307],
    ['/nope', 404],
    ['/favicon.svg', 200],
    [script, 200],
    ['/assets/gone.js', 404],
  ] as const;
  for (const [path, status] of signedInExpected) {
    const response = await page.request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(status);
    expect(response.headers(), path).toMatchObject(HEADERS);
  }

  const publicSignIn = await request.get('/sign-in', { maxRedirects: 0 });
  expect(publicSignIn.status(), '/sign-in').toBe(200);
  expect(publicSignIn.headers(), '/sign-in').toMatchObject(HEADERS);
});
