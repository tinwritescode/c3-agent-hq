import { readFile } from 'node:fs/promises';

import { expect, pageProblems, seedNotes, test } from '../harness';

/** Minimal RFC 4180 CSV parser preserving commas, escaped quotes, and multiline fields. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      // ignore CR before LF
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.length > 1 || (row[0] ?? '') !== '') {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

test('an Owner downloads a Note Export CSV and its rows match their Notes', async ({
  page,
  owner,
  otherOwner,
  stack,
}) => {
  const problems = pageProblems(page);
  const seeded = await seedNotes(owner, [
    { title: 'Groceries', body: 'Milk and eggs' },
    { title: 'Hello, "Export" C3', body: 'Line 1\nLine 2' },
    { title: 'Empty body note' },
  ]);
  await seedNotes(otherOwner, [{ title: 'Other Owner Secret', body: 'Must never appear' }]);

  let exportStatus: number | undefined;
  let exportEngine: string | null = null;
  page.on('response', (response) => {
    if (
      response.request().method() === 'GET' &&
      response.url() === `${stack.apiUrl}/api/v1/notes/export.csv`
    ) {
      exportStatus = response.status();
      exportEngine = response.headers()['x-export-engine'] ?? null;
    }
  });

  await page.goto('/notes');
  await expect(page.getByRole('heading', { name: 'Groceries' })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);

  expect(download.suggestedFilename()).toBe('notes.csv');
  const filePath = await download.path();
  if (filePath === null) {
    throw new Error('expected Chromium download to produce a local file path');
  }
  const csvText = await readFile(filePath, 'utf8');
  const rows = parseCsv(csvText);

  expect(exportStatus).toBe(200);
  expect(exportEngine).toBe('go');
  expect(rows[0]).toEqual([
    'id',
    'owner_id',
    'title',
    'body',
    'version',
    'created_at',
    'updated_at',
  ]);
  expect(rows.slice(1)).toEqual(
    seeded.map((note) => [
      note.id,
      owner.id,
      note.title,
      note.body,
      String(note.version),
      note.created_at,
      note.updated_at,
    ]),
  );
  expect(csvText).not.toContain('Other Owner Secret');

  await expect(page.getByText(/Note Export downloaded \(3 Notes,/)).toBeVisible();
  expect(problems).toEqual([]);
});

test('cancelling an in-flight Note Export aborts the request and downloads nothing', async ({
  page,
  owner,
  stack,
}) => {
  const problems = pageProblems(page);
  await seedNotes(owner, [{ title: 'Groceries' }]);

  let releaseRoute: (() => void) | undefined;
  const routeHold = new Promise<void>((resolve) => {
    releaseRoute = resolve;
  });

  let failedErrorText: string | undefined;
  page.on('requestfailed', (request) => {
    if (request.url() === `${stack.apiUrl}/api/v1/notes/export.csv`) {
      failedErrorText = request.failure()?.errorText;
    }
  });

  let downloadTriggered = false;
  page.on('download', () => {
    downloadTriggered = true;
  });

  await page.route(`${stack.apiUrl}/api/v1/notes/export.csv`, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.continue();
      return;
    }
    await routeHold;
    await route.abort('aborted').catch(() => {});
  });

  try {
    await page.goto('/notes');
    await page.getByRole('button', { name: 'Export CSV' }).click();

    await expect(page.getByText('Starting Note Export…')).toBeVisible();
    await expect(page.getByRole('progressbar', { name: 'Note Export progress' })).toBeVisible();

    await page.getByRole('button', { name: 'Cancel' }).click();

    await expect(page.getByText('Note Export cancelled.')).toBeVisible();
    await expect.poll(() => failedErrorText).toBe('net::ERR_ABORTED');
    expect(downloadTriggered).toBe(false);
    expect(problems).toEqual([]);
  } finally {
    releaseRoute?.();
  }
});

test('a 429 during Note Export shows the countdown and lets the Owner download afterwards', async ({
  page,
  owner,
  stack,
}) => {
  const problems = pageProblems(page);
  await seedNotes(owner, [{ title: 'After Rate Limit', body: 'Downloaded cleanly' }]);

  let attempts = 0;
  await page.route(`${stack.apiUrl}/api/v1/notes/export.csv`, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.continue();
      return;
    }
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({
        status: 429,
        headers: {
          'Content-Type': 'application/problem+json',
          'Retry-After': '2',
          'X-Request-Id': 'e2e-export-429',
          'Access-Control-Allow-Origin': new URL(stack.webUrl).origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Expose-Headers': 'Retry-After, X-Request-Id',
        },
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Too Many Requests',
          status: 429,
          detail: 'rate limit exceeded',
        }),
      });
      return;
    }
    await route.continue();
  });

  await page.goto('/notes');
  await page.getByRole('button', { name: 'Export CSV' }).click();

  await expect(page.getByRole('alert')).toContainText(
    'Too many export requests. Try again in 2 seconds.',
  );
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled();

  await expect(page.getByRole('alert')).toContainText('You can start a Note Export again now.');
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeEnabled();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  const filePath = await download.path();
  if (filePath === null) {
    throw new Error('expected Chromium download to produce a local file path');
  }
  const csvText = await readFile(filePath, 'utf8');
  expect(csvText).toContain('After Rate Limit');
  expect(problems.filter((message) => !message.includes('status of 429'))).toEqual([]);
});
