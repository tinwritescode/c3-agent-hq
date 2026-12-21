import { expect, pageProblems, seedNotes, test } from '../harness';

test('an Owner sees their Notes, and nobody else’s', async ({ page, owner, otherOwner }) => {
  await seedNotes(owner, [{ title: 'Groceries', body: 'Milk and eggs' }, { title: 'Ideas' }]);
  await seedNotes(otherOwner, [{ title: 'Not yours' }]);

  await page.goto('/');

  await expect(page).toHaveURL('/notes');
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('listitem').filter({ hasText: 'Groceries' })).toContainText(
    'Milk and eggs',
  );
  await expect(page.getByText('Not yours')).toHaveCount(0);
});

test('the list is styled, whichever library a class comes from', async ({ page, owner }) => {
  await seedNotes(owner, [{ title: 'Groceries' }, { title: 'Ideas' }]);

  await page.goto('/notes');

  const items = page.getByRole('listitem');
  await expect(items).toHaveCount(2);
  const [first, second] = await Promise.all([
    items.first().boundingBox(),
    items.last().boundingBox(),
  ]);
  if (first === null || second === null) {
    throw new Error('a Note is not on the screen');
  }
  expect(second.y - (first.y + first.height)).toBeGreaterThan(4);
});

test('the server renders the Notes, before any script runs', async ({ openDevice, owner }) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  const page = await openDevice({ javaScriptEnabled: false });

  await page.goto('/notes');

  await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('the browser takes over without asking the API again, then keeps the list fresh', async ({
  page,
  owner,
  stack,
}) => {
  await seedNotes(owner, [{ title: 'Groceries' }]);
  const apiRequests: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith(stack.apiUrl) && !url.endsWith('/api/v1/notes/events')) {
      apiRequests.push(url);
    }
  });
  const problems = pageProblems(page);
  await page.clock.install();

  await page.goto('/notes', { waitUntil: 'load' });
  await expect(page.getByText('Groceries')).toBeVisible();
  expect(apiRequests).toEqual([]);

  // Only a hydrated page refetches, and only once the list is stale.
  await seedNotes(owner, [{ title: 'Written on another device' }]);
  await page.clock.fastForward('00:31');
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
  await expect(page.getByText('Written on another device')).toBeVisible();
  expect(problems).toEqual([]);
});
