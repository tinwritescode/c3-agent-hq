import { confirmNoteAttachment, getNote, presignNoteAttachment } from '@c3/api-contract';

import { expect, pageProblems, seedNotes, test } from '../harness';

// Valid 1x1 transparent PNG.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const TINY_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');

test('an Owner attaches PNG, PDF and text files to a Note, views them via 5-minute private links, and Note Version stays 1', async ({
  owner,
  page,
}) => {
  const problems = pageProblems(page);
  const [note] = await seedNotes(owner, [{ title: 'Project Specs', body: 'See attached files.' }]);
  if (!note) {
    throw new Error('expected seeded note');
  }

  await page.goto(`/notes/${note.id}`);
  await expect(page.getByRole('heading', { name: 'Project Specs' })).toBeVisible();
  await expect(page.getByText('Version 1')).toBeVisible();
  await expect(page.getByText('No Attachments yet.')).toBeVisible();

  // Upload a PNG image, a PDF, and a text file straight to MinIO via presign -> PUT -> confirm.
  await page.getByLabel('Attach files').setInputFiles([
    { name: 'pixel.png', mimeType: 'image/png', buffer: TINY_PNG },
    { name: 'spec.pdf', mimeType: 'application/pdf', buffer: TINY_PDF },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Hello attachment!', 'utf8') },
  ]);

  await expect(page.getByText('pixel.png', { exact: true })).toBeVisible();
  await expect(page.getByText('spec.pdf', { exact: true })).toBeVisible();
  await expect(page.getByText('notes.txt', { exact: true })).toBeVisible();
  await expect(page.getByText('3 of 10')).toBeVisible();

  // Adding Attachments must never change the Note Version (ADR 0010).
  const { data: fetchedNote } = await getNote({
    client: owner.api,
    path: { id: note.id },
    throwOnError: true,
  });
  expect(fetchedNote.version).toBe(1);
  await expect(page.getByText('Version 1')).toBeVisible();

  // Reload to prove persistence in Postgres + MinIO.
  await page.reload();
  await expect(page.getByText('pixel.png', { exact: true })).toBeVisible();
  await expect(page.getByText('spec.pdf', { exact: true })).toBeVisible();
  await expect(page.getByText('notes.txt', { exact: true })).toBeVisible();

  // View the image Attachment: loads inline from MinIO via 5-minute presigned URL without CSP errors.
  const imageItem = page.getByRole('listitem').filter({ hasText: 'pixel.png' });
  await imageItem.getByRole('button', { name: 'View' }).click();
  await expect(imageItem.getByText('Private link expires in 5 minutes.')).toBeVisible();
  const previewImg = imageItem.getByRole('img', { name: 'pixel.png' });
  await expect(previewImg).toBeVisible();
  await expect
    .poll(async () => previewImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth))
    .toBe(1);

  // Verify the presigned link works AND the bare object URL without SigV4 query params is private (403).
  const imageLink = imageItem.getByRole('link', { name: 'Open pixel.png' });
  const signedImageHref = await imageLink.getAttribute('href');
  expect(signedImageHref).toBeTruthy();
  expect(signedImageHref).toContain('X-Amz-Expires=300');
  if (signedImageHref === null) {
    throw new Error('expected presigned image URL');
  }
  const bareImageUrl = new URL(signedImageHref);
  bareImageUrl.search = '';
  const unauthRes = await fetch(bareImageUrl.toString());
  expect(unauthRes.status).toBe(403);

  // View the text Attachment and verify the presigned download URL serves its exact contents.
  const textItem = page.getByRole('listitem').filter({ hasText: 'notes.txt' });
  await textItem.getByRole('button', { name: 'View' }).click();
  const textLink = textItem.getByRole('link', { name: 'Open notes.txt' });
  const signedTextHref = await textLink.getAttribute('href');
  expect(signedTextHref).toBeTruthy();
  if (signedTextHref === null) {
    throw new Error('expected presigned text URL');
  }
  const textRes = await fetch(signedTextHref);
  expect(textRes.status).toBe(200);
  expect(await textRes.text()).toBe('Hello attachment!');

  expect(problems).toEqual([]);
});

test('attaching a file to a new Note saves the Note first and uploads the Attachment', async ({
  page,
}) => {
  const problems = pageProblems(page);
  await page.goto('/notes');

  await page.getByLabel('Title').fill('Trip Receipt');
  await page.getByLabel('Body').fill('Flight confirmation');

  await page.getByLabel('Attach files').setInputFiles({
    name: 'receipt.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Seat 12A', 'utf8'),
  });

  // Navigating to the newly created Note page shows both the saved Note (Version 1) and ready Attachment.
  await expect(page).toHaveURL(/\/notes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: 'Trip Receipt' })).toBeVisible();
  await expect(page.getByText('Version 1')).toBeVisible();
  await expect(page.getByText('receipt.txt', { exact: true })).toBeVisible();
  await expect(page.getByText('1 of 10')).toBeVisible();
  expect(problems).toEqual([]);
});

test('enforces allowed types, 10 MB file size, and 10 Attachments per Note limits', async ({
  owner,
  page,
}) => {
  const problems = pageProblems(page);
  const [note] = await seedNotes(owner, [{ title: 'Limit Enforcement' }]);
  if (!note) {
    throw new Error('expected seeded note');
  }

  await page.goto(`/notes/${note.id}`);

  // Disallowed type rejected immediately.
  await page.getByLabel('Attach files').setInputFiles({
    name: 'archive.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('PK\x03\x04', 'binary'),
  });
  await expect(page.getByRole('alert')).toContainText('not a supported file type');

  // File over 10 MB rejected immediately.
  await page.getByLabel('Attach files').setInputFiles({
    name: 'oversized.txt',
    mimeType: 'text/plain',
    buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 'a'),
  });
  await expect(page.getByRole('alert')).toContainText('exceeds the 10 MB limit');

  // Upload 10 real Attachments via the API + MinIO so we verify the 10-per-Note cap in both API and UI.
  const tinyBody = Buffer.from('ok', 'utf8');
  for (let i = 0; i < 10; i += 1) {
    const { data: presigned } = await presignNoteAttachment({
      client: owner.api,
      path: { noteId: note.id },
      body: {
        filename: `item-${i + 1}.txt`,
        content_type: 'text/plain',
        size_bytes: tinyBody.byteLength,
      },
      throwOnError: true,
    });
    const putRes = await fetch(presigned.upload.url, {
      method: 'PUT',
      headers: presigned.upload.headers,
      body: tinyBody,
    });
    expect(putRes.status).toBe(200);
    await confirmNoteAttachment({
      client: owner.api,
      path: { noteId: note.id, attachmentId: presigned.attachment.id },
      throwOnError: true,
    });
  }

  // An 11th presign at the API must fail with 409 Conflict.
  const eleventh = await presignNoteAttachment({
    client: owner.api,
    path: { noteId: note.id },
    body: { filename: 'eleventh.txt', content_type: 'text/plain', size_bytes: 2 },
  });
  expect(eleventh.response?.status).toBe(409);

  // Reloading the Note page shows 10 of 10 and disables further uploads.
  await page.reload();
  await expect(page.getByText('10 of 10')).toBeVisible();
  await expect(page.getByLabel('Attach files')).toBeDisabled();
  await expect(
    page.getByText('This Note already has the maximum of 10 Attachments.'),
  ).toBeVisible();
  expect(problems).toEqual([]);
});

test('removing an Attachment preserves Note Version and deletes its MinIO object; deleting a Note removes its Attachments and MinIO objects', async ({
  owner,
  page,
}) => {
  const problems = pageProblems(page);
  const [note] = await seedNotes(owner, [
    { title: 'Cleanup Spec', body: 'Remove attachment and delete note' },
  ]);
  if (!note) {
    throw new Error('expected seeded note');
  }

  await page.goto(`/notes/${note.id}`);
  await page.getByLabel('Attach files').setInputFiles([
    { name: 'pixel.png', mimeType: 'image/png', buffer: TINY_PNG },
    { name: 'keep-until-note-delete.txt', mimeType: 'text/plain', buffer: Buffer.from('bye!') },
  ]);

  await expect(page.getByText('pixel.png', { exact: true })).toBeVisible();
  await expect(page.getByText('keep-until-note-delete.txt', { exact: true })).toBeVisible();
  await expect(page.getByText('2 of 10')).toBeVisible();

  // Capture valid presigned GET URLs for both objects before deletion so we can prove MinIO deletes them.
  const imageItem = page.getByRole('listitem').filter({ hasText: 'pixel.png' });
  await imageItem.getByRole('button', { name: 'View' }).click();
  const signedImageHref = await imageItem
    .getByRole('link', { name: 'Open pixel.png' })
    .getAttribute('href');
  expect(signedImageHref).toBeTruthy();
  if (signedImageHref === null) {
    throw new Error('expected presigned image URL');
  }
  expect((await fetch(signedImageHref)).status).toBe(200);

  const textItem = page.getByRole('listitem').filter({ hasText: 'keep-until-note-delete.txt' });
  await textItem.getByRole('button', { name: 'View' }).click();
  const signedTextHref = await textItem
    .getByRole('link', { name: 'Open keep-until-note-delete.txt' })
    .getAttribute('href');
  expect(signedTextHref).toBeTruthy();
  if (signedTextHref === null) {
    throw new Error('expected presigned text URL');
  }
  expect((await fetch(signedTextHref)).status).toBe(200);

  // Cancel removal first -> Attachment stays.
  await imageItem.getByRole('button', { name: 'Remove pixel.png' }).click();
  const removeDialog = page.getByRole('alertdialog');
  await expect(removeDialog).toBeVisible();
  await removeDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(removeDialog).toBeHidden();
  await expect(page.getByText('pixel.png', { exact: true })).toBeVisible();

  // Confirm removal -> Attachment disappears, Note Version stays 1, MinIO object is deleted in background.
  await imageItem.getByRole('button', { name: 'Remove pixel.png' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove Attachment' }).click();

  await expect(page.getByText('pixel.png', { exact: true })).toBeHidden();
  await expect(page.getByText('1 of 10')).toBeVisible();
  await expect(page.getByText('Version 1')).toBeVisible();

  const { data: noteAfterRemove } = await getNote({
    client: owner.api,
    path: { id: note.id },
    throwOnError: true,
  });
  expect(noteAfterRemove.version).toBe(1);

  await expect.poll(async () => (await fetch(signedImageHref)).status).toBe(404);

  // Reload to prove removal persisted in Postgres.
  await page.reload();
  await expect(page.getByText('pixel.png', { exact: true })).toBeHidden();
  await expect(page.getByText('keep-until-note-delete.txt', { exact: true })).toBeVisible();

  // Delete the Note -> Note disappears and the remaining Attachment's MinIO object is deleted in background.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete Note' }).click();
  await expect(page).toHaveURL('/notes');

  await expect.poll(async () => (await fetch(signedTextHref)).status).toBe(404);
  expect(problems).toEqual([]);
});
