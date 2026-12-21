import { expect, pageProblems, seedNotes, test } from '../harness';

test('an Owner edits a Note with If-Match and deletes it with confirmation, updating the list', async ({
  page,
  owner,
  stack,
}) => {
  const problems = pageProblems(page);
  const [created] = await seedNotes(owner, [
    { title: 'Weekly errands', body: 'Post office and bank' },
  ]);
  if (!created) {
    throw new Error('failed to seed note');
  }

  const sentIfMatches: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'PATCH' &&
      request.url() === `${stack.apiUrl}/api/v1/notes/${created.id}`
    ) {
      const header = request.headers()['if-match'];
      if (header !== undefined) {
        sentIfMatches.push(header);
      }
    }
  });

  await page.goto('/notes');
  await expect(page.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('link', { name: /Weekly errands/ }).click();
  await expect(page).toHaveURL(`/notes/${created.id}`);
  await expect(page.getByText('Version 1')).toBeVisible();

  // Edit the Note and verify If-Match: "1" is sent and Version increments to 2.
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Title').fill('Weekly errands (updated)');
  await page.getByLabel('Body').fill('Post office, bank and pharmacy');
  await page.getByRole('button', { name: 'Save changes' }).click();

  await expect(page.getByRole('heading', { name: 'Weekly errands (updated)' })).toBeVisible();
  await expect(page.getByText('Version 2')).toBeVisible();
  await expect(page.getByText('Post office, bank and pharmacy')).toBeVisible();
  expect(sentIfMatches).toEqual(['"1"']);

  // Confirm the updated Note also appears in the list.
  await page.getByRole('link', { name: 'Back to Notes' }).click();
  await expect(page).toHaveURL('/notes');
  await expect(page.getByRole('heading', { name: 'Weekly errands (updated)' })).toBeVisible();

  // Reopen and delete with confirmation; cancelling keeps the Note, confirming removes it.
  await page.getByRole('link', { name: /Weekly errands \(updated\)/ }).click();
  await expect(page).toHaveURL(`/notes/${created.id}`);

  await page.getByRole('button', { name: 'Delete' }).click();
  const deleteDialog = page.getByRole('alertdialog');
  await expect(deleteDialog).toBeVisible();
  await deleteDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(deleteDialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Weekly errands (updated)' })).toBeVisible();

  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();

  await expect(page).toHaveURL('/notes');
  await expect(page.getByRole('listitem')).toHaveCount(0);

  // Persisted in PostgreSQL across a full reload.
  await page.reload();
  await expect(page.getByRole('listitem')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('two devices resolve an Edit Conflict by loading the newest Version with the Draft kept alongside', async ({
  page: laptop,
  openDevice,
  owner,
}) => {
  const laptopProblems = pageProblems(laptop);
  const [created] = await seedNotes(owner, [{ title: 'Trip plan', body: 'Book train' }]);
  if (!created) {
    throw new Error('failed to seed note');
  }

  const phone = await openDevice();
  const phoneProblems = pageProblems(phone);

  // Both devices open the same Note at Version 1 and begin editing.
  await laptop.goto(`/notes/${created.id}`);
  await phone.goto(`/notes/${created.id}`);
  await expect(laptop.getByText('Version 1')).toBeVisible();
  await expect(phone.getByText('Version 1')).toBeVisible();

  await laptop.getByRole('button', { name: 'Edit' }).click();
  await laptop.getByLabel('Title').fill('Trip plan (laptop)');
  await laptop.getByLabel('Body').fill('Book train and museum');

  // Phone saves first -> server advances to Version 2.
  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByLabel('Title').fill('Trip plan (phone)');
  await phone.getByLabel('Body').fill('Book train and hotel');
  await phone.getByRole('button', { name: 'Save changes' }).click();
  await expect(phone.getByText('Version 2')).toBeVisible();

  // Laptop saves with stale If-Match: "1" -> 412 opens the Edit Conflict dialog.
  await laptop.getByRole('button', { name: 'Save changes' }).click();
  const conflictDialog = laptop.getByRole('alertdialog');
  await expect(conflictDialog).toBeVisible();
  await expect(conflictDialog.getByRole('heading', { name: 'Edit Conflict' })).toBeVisible();

  // Owner chooses Load newest Version: editor shows Version 2, Draft stays beside it unmerged.
  await conflictDialog.getByRole('button', { name: 'Load newest Version' }).click();
  await expect(conflictDialog).toBeHidden();
  await expect(laptop.getByText('Version 2')).toBeVisible();
  await expect(laptop.getByLabel('Title')).toHaveValue('Trip plan (phone)');
  await expect(laptop.getByLabel('Body')).toHaveValue('Book train and hotel');
  await expect(laptop.getByRole('heading', { name: 'Your Draft (from Version 1)' })).toBeVisible();
  await expect(laptop.getByText('Trip plan (laptop)')).toBeVisible();
  await expect(laptop.getByText('Book train and museum')).toBeVisible();

  // Owner manually combines both and saves against Version 2 -> Version 3.
  await laptop.getByLabel('Title').fill('Trip plan (combined)');
  await laptop.getByLabel('Body').fill('Book train, hotel and museum');
  await laptop.getByRole('button', { name: 'Save changes' }).click();

  await expect(laptop.getByRole('heading', { name: 'Trip plan (combined)' })).toBeVisible();
  await expect(laptop.getByText('Version 3')).toBeVisible();
  await expect(laptop.getByText('Book train, hotel and museum')).toBeVisible();

  // Reloading on the second device confirms Version 3 is persisted.
  await phone.reload();
  await expect(phone.getByRole('heading', { name: 'Trip plan (combined)' })).toBeVisible();
  await expect(phone.getByText('Version 3')).toBeVisible();

  expect(laptopProblems.filter((problem) => !problem.includes('412'))).toEqual([]);
  expect(phoneProblems).toEqual([]);
});

test('two devices resolve an Edit Conflict with an explicitly confirmed Overwrite', async ({
  page: laptop,
  openDevice,
  owner,
  stack,
}) => {
  const laptopProblems = pageProblems(laptop);
  const [created] = await seedNotes(owner, [{ title: 'Menu', body: 'Soup' }]);
  if (!created) {
    throw new Error('failed to seed note');
  }

  const phone = await openDevice();
  const phoneProblems = pageProblems(phone);

  const laptopIfMatches: string[] = [];
  laptop.on('request', (request) => {
    if (
      request.method() === 'PATCH' &&
      request.url() === `${stack.apiUrl}/api/v1/notes/${created.id}`
    ) {
      const header = request.headers()['if-match'];
      if (header !== undefined) {
        laptopIfMatches.push(header);
      }
    }
  });

  await laptop.goto(`/notes/${created.id}`);
  await phone.goto(`/notes/${created.id}`);

  await laptop.getByRole('button', { name: 'Edit' }).click();
  await laptop.getByLabel('Title').fill('Menu (laptop override)');
  await laptop.getByLabel('Body').fill('Soup and salad');

  await phone.getByRole('button', { name: 'Edit' }).click();
  await phone.getByLabel('Title').fill('Menu (phone)');
  await phone.getByLabel('Body').fill('Pasta');
  await phone.getByRole('button', { name: 'Save changes' }).click();
  await expect(phone.getByText('Version 2')).toBeVisible();

  // Laptop gets 412 and clicks Overwrite -> must confirm explicitly before If-Match: * is sent.
  await laptop.getByRole('button', { name: 'Save changes' }).click();
  const conflictDialog = laptop.getByRole('alertdialog');
  await expect(conflictDialog.getByRole('heading', { name: 'Edit Conflict' })).toBeVisible();

  await conflictDialog.getByRole('button', { name: 'Overwrite' }).click();
  await expect(conflictDialog.getByRole('heading', { name: 'Confirm Overwrite' })).toBeVisible();
  expect(laptopIfMatches).toEqual(['"1"']);

  await conflictDialog.getByRole('button', { name: 'Confirm Overwrite' }).click();

  await expect(laptop.getByRole('heading', { name: 'Menu (laptop override)' })).toBeVisible();
  await expect(laptop.getByText('Version 3')).toBeVisible();
  await expect(laptop.getByText('Soup and salad')).toBeVisible();
  expect(laptopIfMatches).toEqual(['"1"', '*']);

  await phone.reload();
  await expect(phone.getByRole('heading', { name: 'Menu (laptop override)' })).toBeVisible();
  await expect(phone.getByText('Version 3')).toBeVisible();

  expect(laptopProblems.filter((problem) => !problem.includes('412'))).toEqual([]);
  expect(phoneProblems).toEqual([]);
});

test('saving a Note deleted on another device lets the Owner save the Draft as a new Note or discard it', async ({
  page: laptop,
  openDevice,
  owner,
}) => {
  const laptopProblems = pageProblems(laptop);
  const [firstNote, secondNote] = await seedNotes(owner, [
    { title: 'Note to keep as new', body: 'Initial body 1' },
    { title: 'Note to discard', body: 'Initial body 2' },
  ]);
  if (!firstNote || !secondNote) {
    throw new Error('failed to seed notes');
  }

  const phone = await openDevice();
  const phoneProblems = pageProblems(phone);

  // Case 1: Deleted on phone, Laptop saves Draft as a brand-new Note.
  await laptop.goto(`/notes/${firstNote.id}`);
  await phone.goto(`/notes/${firstNote.id}`);

  await laptop.getByRole('button', { name: 'Edit' }).click();
  await laptop.getByLabel('Title').fill('Rescued Draft');
  await laptop.getByLabel('Body').fill('Do not lose this content');

  await phone.getByRole('button', { name: 'Delete' }).click();
  await phone.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();
  await expect(phone).toHaveURL('/notes');

  await laptop.getByRole('button', { name: 'Save changes' }).click();
  const saveDialog = laptop.getByRole('alertdialog');
  await expect(saveDialog.getByRole('heading', { name: 'This Note was deleted' })).toBeVisible();

  await saveDialog.getByRole('button', { name: 'Save Draft as new Note' }).click();
  await expect(laptop).not.toHaveURL(new RegExp(firstNote.id));
  await expect(laptop).toHaveURL(/\/notes\/[\da-f-]+$/);
  await expect(laptop.getByRole('heading', { name: 'Rescued Draft' })).toBeVisible();
  await expect(laptop.getByText('Do not lose this content')).toBeVisible();
  await expect(laptop.getByText('Version 1')).toBeVisible();

  // Case 2: Deleted on phone, Laptop discards the Draft and returns to the updated list.
  await laptop.goto(`/notes/${secondNote.id}`);
  await phone.goto(`/notes/${secondNote.id}`);

  await laptop.getByRole('button', { name: 'Edit' }).click();
  await laptop.getByLabel('Title').fill('Unneeded Draft');

  await phone.getByRole('button', { name: 'Delete' }).click();
  await phone.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();
  await expect(phone).toHaveURL('/notes');

  await laptop.getByRole('button', { name: 'Save changes' }).click();
  const discardDialog = laptop.getByRole('alertdialog');
  await expect(discardDialog.getByRole('heading', { name: 'This Note was deleted' })).toBeVisible();

  await discardDialog.getByRole('button', { name: 'Discard Draft' }).click();
  await expect(laptop).toHaveURL('/notes');
  await expect(laptop.getByRole('listitem')).toHaveCount(1);
  await expect(laptop.getByRole('heading', { name: 'Rescued Draft' })).toBeVisible();

  expect(laptopProblems.filter((problem) => !problem.includes('404'))).toEqual([]);
  expect(phoneProblems).toEqual([]);
});
