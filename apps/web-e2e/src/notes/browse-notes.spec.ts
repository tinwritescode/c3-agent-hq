import { expect, seedNotes, test } from '../harness';

test('an Owner sees their Notes newest first and loads more as they scroll', async ({
  page,
  owner,
  stack,
}) => {
  const inputs = Array.from({ length: 25 }, (_, index) => ({
    title: `Note ${String(index + 1).padStart(2, '0')}`,
    body: `Body for note ${index + 1}`,
  }));
  await seedNotes(owner, inputs);

  const cursorRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${stack.apiUrl}/api/v1/notes`)) {
      cursorRequests.push(request.url());
    }
  });

  await page.goto('/notes');

  const items = page.getByRole('listitem');
  await expect(items).toHaveCount(20);

  await page.getByRole('button', { name: 'Load more Notes' }).scrollIntoViewIfNeeded();

  await expect(items).toHaveCount(25);
  await expect(items.first()).toContainText('Note 25');
  await expect(items.last()).toContainText('Note 01');
  await expect(page.getByText('You have reached the end of your Notes.')).toBeVisible();
  expect(cursorRequests.some((url) => new URL(url).searchParams.has('cursor'))).toBe(true);
});

test('search and sort live in the URL, can be bookmarked, and invalid params fall back', async ({
  page,
  owner,
}) => {
  await seedNotes(owner, [
    { title: 'Zebra checklist', body: 'Pack tent' },
    { title: 'Groceries', body: 'Milk and eggs' },
    { title: 'Alpha ideas', body: 'Build something calm' },
  ]);

  await page.goto('/notes');

  const items = page.getByRole('listitem');
  await expect(items).toHaveCount(3);
  await expect(items.first()).toContainText('Alpha ideas');

  await page.getByLabel('Search Notes').fill('Groceries');
  await expect(page).toHaveURL(/\/notes\?q=Groceries$/);
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('Groceries');

  await page.getByLabel('Sort Notes').selectOption('oldest');
  await expect(page).toHaveURL(/\/notes\?q=Groceries&sort=oldest$/);

  // Bookmarking and reopening the URL restores both search and sort.
  await page.goto('/notes?q=Pack&sort=title');
  await expect(page.getByLabel('Search Notes')).toHaveValue('Pack');
  await expect(page.getByLabel('Sort Notes')).toHaveValue('title');
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('Zebra checklist');

  // Invalid search params fall back to defaults without breaking the page.
  await page.goto('/notes?sort=not-a-valid-sort');
  await expect(page.getByLabel('Sort Notes')).toHaveValue('newest');
  await expect(items).toHaveCount(3);
  await expect(items.first()).toContainText('Alpha ideas');
});

test('opening a Note shows its own page with metadata, and a missing Note shows not found', async ({
  page,
  owner,
  otherOwner,
}) => {
  const [created] = await seedNotes(owner, [
    { title: 'Trip plan', body: 'Passport, adapter and train ticket' },
  ]);
  const [someoneElses] = await seedNotes(otherOwner, [{ title: 'Private note' }]);
  if (!created || !someoneElses) {
    throw new Error('failed to seed notes');
  }

  await page.goto('/notes');
  await page.getByRole('link', { name: /Trip plan/ }).click();

  await expect(page).toHaveURL(`/notes/${created.id}`);
  await expect(page.getByRole('heading', { name: 'Trip plan' })).toBeVisible();
  await expect(page.getByText('Passport, adapter and train ticket')).toBeVisible();
  await expect(page.getByText('Version 1')).toBeVisible();

  // Direct SSR visit carries the Note's title and preview metadata.
  const directResponse = await page.goto(`/notes/${created.id}`);
  expect(directResponse?.status()).toBe(200);
  await expect(page).toHaveTitle('Trip plan · Notes · C3');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    'content',
    'Passport, adapter and train ticket',
  );
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
    'content',
    'Trip plan · Notes · C3',
  );
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute(
    'content',
    'Passport, adapter and train ticket',
  );

  // Missing UUID returns 404 and renders the router NotFound page.
  const missingResponse = await page.goto('/notes/00000000-0000-4000-8000-000000000000');
  expect(missingResponse?.status()).toBe(404);
  await expect(page.getByRole('alert')).toContainText('Page not found');
  await expect(page.getByRole('link', { name: 'Go to your Notes' })).toHaveAttribute(
    'href',
    '/notes',
  );

  // Another Owner's Note also shows Not Found.
  const foreignResponse = await page.goto(`/notes/${someoneElses.id}`);
  expect(foreignResponse?.status()).toBe(404);
  await expect(page.getByRole('alert')).toContainText('Page not found');
});
