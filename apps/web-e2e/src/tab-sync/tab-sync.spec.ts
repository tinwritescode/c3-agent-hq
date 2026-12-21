import { expect, pageProblems, seedNotes, test } from '../harness';

test('creating a Note in one tab shows it in another open tab without reloading', async ({
  page: tab1,
  context,
}) => {
  const tab2 = await context.newPage();
  const problems1 = pageProblems(tab1);
  const problems2 = pageProblems(tab2);

  await tab1.goto('/notes', { waitUntil: 'load' });
  await tab2.goto('/notes', { waitUntil: 'load' });

  await tab1.getByLabel('Title').fill('Synced across tabs');
  await tab1.getByLabel('Body').fill('Created in the first tab');
  await tab1.getByRole('button', { name: 'Save Note' }).click();

  await expect(tab1.getByRole('heading', { name: 'Synced across tabs' })).toBeVisible();
  await expect(tab2.getByRole('heading', { name: 'Synced across tabs' })).toBeVisible();
  await expect(tab2.getByRole('listitem').getByText('Created in the first tab')).toBeVisible();

  // Opening the synced Note from the second tab reaches its persisted detail route.
  await tab2.getByRole('heading', { name: 'Synced across tabs' }).click();
  await expect(tab2).toHaveURL(/\/notes\/[\w-]+$/);
  await expect(tab2.getByRole('heading', { level: 1, name: 'Synced across tabs' })).toBeVisible();
  await expect(tab2.getByText('Created in the first tab')).toBeVisible();

  expect(problems1).toEqual([]);
  expect(problems2).toEqual([]);
});

test('signing out in one tab signs out another open tab and clears cached Notes', async ({
  page: tab1,
  context,
  owner,
}) => {
  await seedNotes(owner, [{ title: 'Private across tabs', body: 'Must vanish on sign-out' }]);

  const tab2 = await context.newPage();
  const problems1 = pageProblems(tab1);
  const problems2 = pageProblems(tab2);

  await tab1.goto('/notes', { waitUntil: 'load' });
  await tab2.goto('/notes', { waitUntil: 'load' });

  await expect(tab1.getByRole('heading', { name: 'Private across tabs' })).toBeVisible();
  await expect(tab2.getByRole('heading', { name: 'Private across tabs' })).toBeVisible();

  await tab1.getByRole('button', { name: 'Sign out' }).click();

  await expect(tab1).toHaveURL('/sign-in');
  await expect(tab1.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();

  await expect(tab2).toHaveURL('/sign-in');
  await expect(tab2.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();
  await expect(tab2.getByText('Private across tabs')).toHaveCount(0);

  // Confirm the persisted IndexedDB query cache is also cleared.
  await expect
    .poll(() =>
      tab2.evaluate(
        () =>
          new Promise<unknown>((resolve) => {
            const request = indexedDB.open('c3-query-cache', 1);
            request.addEventListener('upgradeneeded', () => {
              if (!request.result.objectStoreNames.contains('cache')) {
                request.result.createObjectStore('cache');
              }
            });
            request.addEventListener('success', () => {
              const db = request.result;
              const tx = db.transaction('cache', 'readonly');
              const get = tx.objectStore('cache').get('tanstack-query');
              get.addEventListener('success', () => {
                resolve(get.result ?? null);
              });
              tx.addEventListener('complete', () => {
                db.close();
              });
            });
            request.addEventListener('error', () => {
              resolve(null);
            });
          }),
      ),
    )
    .toBeNull();

  expect(problems1).toEqual([]);
  expect(problems2).toEqual([]);
});

test('signing in on one tab updates another signed-out tab to its destination', async ({
  openDevice,
  owner,
}) => {
  await seedNotes(owner, [
    { title: 'Ready after sign-in', body: 'Visible in both tabs' },
    { title: 'Unrelated Note', body: 'Filtered out by search' },
  ]);

  const tab1 = await openDevice({ owner: null });
  const tab2 = await tab1.context().newPage();
  const problems1 = pageProblems(tab1);
  const problems2 = pageProblems(tab2);

  await tab1.goto('/sign-in', { waitUntil: 'networkidle' });
  await tab2.goto('/notes?q=Ready', { waitUntil: 'networkidle' });

  await expect(tab1).toHaveURL('/sign-in');
  await expect(tab2).toHaveURL('/sign-in?redirect=%2Fnotes%3Fq%3DReady');

  await tab1.getByLabel('Owner ID').fill(owner.id);
  await tab1.getByRole('button', { name: 'Sign in' }).click();

  await expect(tab1).toHaveURL('/notes');
  await expect(tab1.getByRole('heading', { name: 'Ready after sign-in' })).toBeVisible();

  await expect(tab2).toHaveURL('/notes?q=Ready');
  await expect(tab2.getByRole('heading', { name: 'Ready after sign-in' })).toBeVisible();
  await expect(tab2.getByRole('heading', { name: 'Unrelated Note' })).toHaveCount(0);
  await expect(tab2.getByRole('searchbox')).toHaveValue('Ready');

  expect(problems1).toEqual([]);
  expect(problems2).toEqual([]);
});
