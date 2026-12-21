import { randomUUID } from 'node:crypto';

import { zNoteImportJobResponseDto } from '@c3/api-contract/zod';
import { Client } from 'pg';

import { expect, pageProblems, test } from '../harness';

test('an Owner imports Notes in the background, stops polling after completion, and sees the new Notes', async ({
  page,
  stack,
}) => {
  const problems = pageProblems(page);
  let enqueueStatus: number | undefined;
  let enqueuedJobId: string | undefined;
  const pollUrls: string[] = [];

  page.on('response', async (response) => {
    if (
      response.request().method() === 'POST' &&
      response.url() === `${stack.apiUrl}/api/v1/notes/imports`
    ) {
      enqueueStatus = response.status();
      const parsed = zNoteImportJobResponseDto.safeParse(await response.json());
      if (parsed.success) {
        enqueuedJobId = parsed.data.id;
      }
    }
  });
  page.on('request', (request) => {
    if (
      request.method() === 'GET' &&
      request.url().startsWith(`${stack.apiUrl}/api/v1/notes/imports/`)
    ) {
      pollUrls.push(request.url());
    }
  });

  await page.goto('/notes');
  await expect(page.getByText('No Notes yet')).toBeVisible();

  await page.getByRole('link', { name: 'Import Notes' }).click();
  await expect(page).toHaveURL('/notes/import');

  await page
    .getByLabel('Notes (CSV or JSON)')
    .fill(
      [
        'title,body',
        'Groceries,Milk and eggs',
        'Ideas,Build the background importer',
        'Reading list,Designing Data-Intensive Applications',
      ].join('\n'),
    );
  await expect(page.getByText('Ready to import 3 Notes.')).toBeVisible();

  await page.getByRole('button', { name: 'Start Import Job' }).click();

  await expect(page.getByText('Completed')).toBeVisible();
  await expect(page.getByText('3 of 3 Notes imported')).toBeVisible();
  expect(enqueueStatus).toBe(202);
  expect(enqueuedJobId).toBeTruthy();
  if (enqueuedJobId !== undefined) {
    await expect(page.getByText(enqueuedJobId)).toBeVisible();
  }

  // Verify polling stops once the job is completed.
  const pollsAtCompletion = pollUrls.length;
  await page.waitForTimeout(1_500);
  expect(pollUrls.length).toBe(pollsAtCompletion);

  // Returning to the Note list shows the newly imported Notes without a full reload.
  await page.getByRole('link', { name: 'View Notes' }).click();
  await expect(page).toHaveURL('/notes');
  await expect(page.getByRole('listitem')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ideas' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Reading list' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('returning to the import page resumes tracking the same job', async ({ page, stack }) => {
  const problems = pageProblems(page);
  let enqueuedJobId: string | undefined;

  page.on('response', async (response) => {
    if (
      response.request().method() === 'POST' &&
      response.url() === `${stack.apiUrl}/api/v1/notes/imports`
    ) {
      const parsed = zNoteImportJobResponseDto.safeParse(await response.json());
      if (parsed.success) {
        enqueuedJobId = parsed.data.id;
      }
    }
  });

  await page.goto('/notes/import');
  await page
    .getByLabel('Notes (CSV or JSON)')
    .fill('title,body\nFirst Note,Body 1\nSecond Note,Body 2');
  await page.getByRole('button', { name: 'Start Import Job' }).click();

  await expect(page.getByText('Completed')).toBeVisible();
  expect(enqueuedJobId).toBeTruthy();
  if (enqueuedJobId === undefined) {
    throw new Error('expected import job id from 202 response');
  }
  await expect(page.getByText(enqueuedJobId)).toBeVisible();

  // Leave for the Notes page, then navigate back via the plain link (no ?job= query string).
  await page.getByRole('link', { name: 'Back to Notes' }).click();
  await expect(page).toHaveURL('/notes');

  await page.getByRole('link', { name: 'Import Notes' }).click();
  await expect(page).toHaveURL('/notes/import');
  await expect(page.getByText(enqueuedJobId)).toBeVisible();
  await expect(page.getByText('Completed')).toBeVisible();

  // Reloading the page also resumes tracking the same job.
  await page.reload();
  await expect(page.getByText(enqueuedJobId)).toBeVisible();
  await expect(page.getByText('Completed')).toBeVisible();
  expect(problems).toEqual([]);
});

test('a failed Note Import Job shows the reason from the API and stops polling', async ({
  page,
  owner,
  stack,
}) => {
  const problems = pageProblems(page);
  const jobId = randomUUID();
  const pollUrls: string[] = [];

  // Enqueue a job with an empty payload directly in the outbox so the real Go engine worker
  // claims it and marks it failed with its validation reason.
  const client = new Client({ connectionString: stack.databaseUrl });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO note_import_jobs (id, owner_id, status, payload, total_items)
       VALUES ($1, $2, 'pending', '[]'::jsonb, 0)`,
      [jobId, owner.id],
    );
  } finally {
    await client.end();
  }

  page.on('request', (request) => {
    if (
      request.method() === 'GET' &&
      request.url() === `${stack.apiUrl}/api/v1/notes/imports/${jobId}`
    ) {
      pollUrls.push(request.url());
    }
  });

  await page.goto(`/notes/import?job=${jobId}`);

  await expect(page.getByText(jobId)).toBeVisible();
  await expect(page.getByText('Failed')).toBeVisible();
  await expect(page.getByText('import payload must contain at least 1 note')).toBeVisible();

  const pollsAtFailure = pollUrls.length;
  await page.waitForTimeout(1_500);
  expect(pollUrls.length).toBe(pollsAtFailure);
  expect(problems).toEqual([]);
});
