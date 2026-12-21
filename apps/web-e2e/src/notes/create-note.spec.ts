import { expect, pageProblems, test } from '../harness';

test('an Owner creates a Note and sees it at once, including 120 Unicode emoji', async ({
  page,
}) => {
  const problems = pageProblems(page);
  await page.goto('/notes');

  const emojiTitle = '🎉'.repeat(120);
  await page.getByLabel('Title').fill(emojiTitle);
  await page.getByLabel('Body').fill('Created from the web app');
  await page.getByRole('button', { name: 'Save Note' }).click();

  await expect(page.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: emojiTitle })).toBeVisible();
  await expect(page.getByRole('listitem').getByText('Created from the web app')).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('');

  // Persisted in PostgreSQL across a full reload.
  await page.reload();
  await expect(page.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: emojiTitle })).toBeVisible();
  expect(problems).toEqual([]);
});

test('a double-clicked or retried save sends one Idempotency-Key and creates only one Note', async ({
  page,
  stack,
}) => {
  const problems = pageProblems(page);
  await page.goto('/notes');

  const sentKeys: string[] = [];
  let replayedHeader: string | undefined;
  let interceptFirst = true;

  await page.route(`${stack.apiUrl}/api/v1/notes`, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') {
      await route.continue();
      return;
    }

    const key = request.headers()['idempotency-key'];
    if (key !== undefined) {
      sentKeys.push(key);
    }

    if (interceptFirst) {
      interceptFirst = false;
      // Let the real API commit the Note and record the Idempotency-Key, then simulate a dropped
      // connection so the browser never receives the 201 and rolls back its optimistic insert.
      const realResponse = await route.fetch();
      expect(realResponse.status()).toBe(201);
      await route.abort('failed');
      return;
    }

    const replayResponse = await route.fetch();
    replayedHeader = replayResponse.headers()['idempotency-replayed'];
    await route.fulfill({ response: replayResponse });
  });

  await page.getByLabel('Title').fill('Only once');
  await page.getByLabel('Body').fill('Must never duplicate');

  // Double-click the save button rapidly; only one request is sent for the first attempt.
  await page.getByRole('button', { name: 'Save Note' }).dblclick();

  // The dropped connection rolls back the optimistic Note and keeps the Draft in the form.
  await expect(page.getByRole('alert')).toContainText('We could not reach the server');
  await expect(page.getByRole('listitem')).toHaveCount(0);
  await expect(page.getByLabel('Title')).toHaveValue('Only once');
  expect(sentKeys).toHaveLength(1);

  // Clicking Save again replays the same Idempotency-Key against the real API.
  await page.getByRole('button', { name: 'Save Note' }).click();

  await expect(page.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Only once' })).toBeVisible();
  // Wait for the mutation to settle (form resets only after the API response returns, not on
  // the optimistic insert) before inspecting the captured response header or unrouting.
  await expect(page.getByLabel('Title')).toHaveValue('');
  expect(sentKeys).toHaveLength(2);
  expect(sentKeys[0]).toMatch(/^[\w-]{36}$/);
  expect(sentKeys[1]).toBe(sentKeys[0]);
  expect(replayedHeader).toBe('true');

  // Reloading from the API proves only one Note exists in PostgreSQL.
  await page.unroute(`${stack.apiUrl}/api/v1/notes`);
  await page.reload();
  await expect(page.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Only once' })).toBeVisible();
  expect(problems.filter((problem) => !problem.includes('net::ERR_FAILED'))).toEqual([]);
});

test('field validation rejects empty and over-limit titles, and server 422 maps to the field', async ({
  page,
  stack,
}) => {
  await page.goto('/notes');

  // Empty title rejected client-side next to the field.
  await page.getByRole('button', { name: 'Save Note' }).click();
  await expect(page.getByLabel('Title')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Title is required')).toBeVisible();

  // 121 emojis rejected in Unicode code points next to the field.
  await page.getByLabel('Title').fill('🎉'.repeat(121));
  await page.getByRole('button', { name: 'Save Note' }).click();
  await expect(page.getByText('Must be at most 120 characters')).toBeVisible();

  // Server-side 422 problem details map directly to the matching field.
  let forceServer422 = true;
  await page.route(`${stack.apiUrl}/api/v1/notes`, async (route) => {
    if (route.request().method() === 'POST' && forceServer422) {
      forceServer422 = false;
      await route.fulfill({
        status: 422,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          title: 'Unprocessable Entity',
          status: 422,
          detail: 'validation failed',
          errors: [{ location: 'body.title', message: 'Title rejected by policy' }],
        }),
      });
      return;
    }
    await route.continue();
  });

  await page.getByLabel('Title').fill('Needs review');
  await page.getByRole('button', { name: 'Save Note' }).click();
  await expect(page.getByLabel('Title')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Title rejected by policy')).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(0);

  // Fixing the title clears the error and saves cleanly.
  await page.getByLabel('Title').fill('Valid Note');
  await page.getByRole('button', { name: 'Save Note' }).click();
  await expect(page.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Valid Note' })).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('');
});

test('a Draft survives leaving and returning to the form, then clears once saved', async ({
  page,
}) => {
  const problems = pageProblems(page);
  await page.goto('/notes');

  await page.getByLabel('Title').fill('Work in progress');
  await page.getByLabel('Body').fill('Do not lose this typing');

  // Leave the page via client-side navigation and return through the link.
  await page.getByRole('link', { name: 'Import Notes' }).click();
  await expect(page).toHaveURL('/notes/import');
  await page.getByRole('link', { name: 'Back to Notes' }).click();
  await expect(page).toHaveURL('/notes');

  await expect(page.getByLabel('Title')).toHaveValue('Work in progress');
  await expect(page.getByLabel('Body')).toHaveValue('Do not lose this typing');

  // Also survives a full document reload with zero hydration errors.
  await page.reload();
  await expect(page.getByLabel('Title')).toHaveValue('Work in progress');
  await expect(page.getByLabel('Body')).toHaveValue('Do not lose this typing');

  // Saving clears the Draft so reloading leaves the form empty.
  await page.getByRole('button', { name: 'Save Note' }).click();
  await expect(page.getByRole('heading', { name: 'Work in progress' })).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('');

  await page.reload();
  await expect(page.getByLabel('Title')).toHaveValue('');
  await expect(page.getByLabel('Body')).toHaveValue('');
  expect(problems).toEqual([]);
});
