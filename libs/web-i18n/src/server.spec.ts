import { setTimeout as sleep } from 'node:timers/promises';

import { expect, test } from 'vitest';

import { getLocale } from './index';
import { withRequestLocale } from './server';

const request = (path: string) => new Request(new URL(path, 'http://web.test'));

async function localeAfterWaiting(ms: number) {
  await sleep(ms);
  return getLocale();
}

test('two requests at once each keep the locale of their own URL', async () => {
  const locales = await Promise.all([
    withRequestLocale(request('/vi/notes'), () => localeAfterWaiting(10)),
    withRequestLocale(request('/notes'), () => localeAfterWaiting(5)),
    withRequestLocale(request('/fr/notes'), () => localeAfterWaiting(1)),
  ]);

  expect(locales).toEqual(['vi', 'en', 'en']);
});
