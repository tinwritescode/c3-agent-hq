import { expect, pageProblems, seedNotes, test } from '../harness';

test('an Owner switches the language and stays on the page', async ({ page, owner }) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  const problems = pageProblems(page);
  await page.goto('/notes');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await page.getByRole('link', { name: 'Tiếng Việt' }).click();

  await expect(page).toHaveURL('/vi/notes');
  await expect(page).toHaveTitle('Ghi chú · C3');
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  await expect(page.getByRole('heading', { name: 'Ghi chú', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Ghi chú', exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'English' }).click();
  await expect(page).toHaveURL('/notes');
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  // Server and browser agree on every text, or hydration reports it here.
  expect(problems).toEqual([]);
});

test('a shared Vietnamese link opens in Vietnamese, and its links stay so', async ({
  openDevice,
  otherOwner,
}) => {
  // Whoever gets the link has another account and an English browser.
  const page = await openDevice({ owner: otherOwner, locale: 'en-US' });

  const response = await page.goto('/vi/notes');

  expect(await response?.text()).toContain('Chưa có ghi chú nào');
  await expect(page).toHaveURL('/vi/notes');
  await expect(page.getByText('Chưa có ghi chú nào')).toBeVisible();

  // A link of the app, followed in the browser.
  await page.goto('/vi/nope', { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: 'Về trang ghi chú' }).click();
  await expect(page).toHaveURL('/vi/notes');
  await expect(page.getByText('Chưa có ghi chú nào')).toBeVisible();

  // A redirect of the app, answered by the server.
  await page.goto('/vi');
  await expect(page).toHaveURL('/vi/notes');
});

for (const [name, address, expected] of [
  ['English, spelled out,', '/en/notes?q=milk', '/notes?q=milk'],
  ['a locale we do not have', '/fr/notes?q=milk', '/notes?q=milk'],
  ['a locale and another host', '/fr//evil.example', '/evil.example'],
] as const) {
  test(`${name} falls back to English`, async ({ page }) => {
    await page.goto(address);

    await expect(page).toHaveURL(expected);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
}
