import { expect, expectNoA11yViolations, seedNotes, test } from '../harness';

test('every page meets WCAG 2.2 AA in light and dark mode', async ({ owner, openDevice }) => {
  const [note] = await seedNotes(owner, [{ title: 'Groceries', body: 'Milk and eggs' }]);

  for (const colorScheme of ['light', 'dark'] as const) {
    const page = await openDevice({ colorScheme });

    await page.goto('/notes');
    await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
    await expectNoA11yViolations(page);

    if (note !== undefined) {
      await page.goto(`/notes/${note.id}`);
      await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
      await expectNoA11yViolations(page);
    }

    await page.goto('/notes/import');
    await expect(page.getByRole('heading', { name: 'Import Notes' })).toBeVisible();
    await expectNoA11yViolations(page);

    await page.goto('/nope');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expectNoA11yViolations(page);

    await page.goto('/vi/notes');
    await expect(page.getByRole('heading', { name: 'Ghi chú', exact: true })).toBeVisible();
    await expectNoA11yViolations(page);

    await page.goto('/agents');
    await expect(page.getByRole('heading', { name: 'Agent HQ', exact: true })).toBeVisible();
    await expect(page.getByText('Live Agent HQ Floor')).toBeVisible();
    await expectNoA11yViolations(page);

    await page.goto('/vi/agents');
    await expect(page.getByRole('heading', { name: 'Agent HQ', exact: true })).toBeVisible();
    await expect(page.getByText('Sàn văn phòng Agent HQ trực tiếp')).toBeVisible();
    await expectNoA11yViolations(page);

    const visitor = await openDevice({ owner: null, colorScheme });
    await visitor.goto('/sign-in');
    await expect(visitor.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();
    await expectNoA11yViolations(visitor);
  }
});

test('fails when a page has a WCAG 2.2 AA violation', async ({ page }) => {
  await page.goto('/notes');
  await expect(page.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();

  await page.evaluate(() => {
    const img = document.createElement('img');
    img.src = '/favicon.svg';
    const button = document.createElement('button');
    button.type = 'button';
    document.body.append(img, button);
  });

  await expect(expectNoA11yViolations(page)).rejects.toThrow(/image-alt/);
  await expect(expectNoA11yViolations(page)).rejects.toThrow(/button-name/);
});
