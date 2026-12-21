import { type Browser, test } from '@playwright/test';

export async function secondDevice(browser: Browser) {
  return (await browser.newContext()).newPage();
}

test('opens nothing', () => {});
