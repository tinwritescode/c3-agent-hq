import { handleListNotes, problemResponse } from '@c3/api-contract/msw';
import { listNotesOptions } from '@c3/api-contract/react-query';
import { useApiClient } from '@c3/web-data-access/api-client';
import { aNote, aNotePage, renderWithApi, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { useQuery } from '@tanstack/react-query';
import { HttpResponse } from 'msw';
import { afterEach, expect } from 'vitest';

import { renderApp } from '../testing/render-app';

import { RateLimitBanner } from './rate-limit-banner';

const rateLimitedProblem = {
  title: 'Too Many Requests',
  status: 429,
  detail: 'rate limit exceeded; retry shortly',
} as const;
const groceries = aNotePage([aNote({ title: 'Groceries' })]);

function NotesProbe() {
  const { data } = useQuery(listNotesOptions({ client: useApiClient() }));
  return <p>{data?.items.map(({ title }) => title).join(', ')}</p>;
}

afterEach(() => {
  setTestLocale('en');
});

test('shows a live countdown from Retry-After on 429 and retries automatically', async ({
  api,
}) => {
  let attempt = 0;
  api.use(
    handleListNotes(() => {
      attempt += 1;
      if (attempt === 1) {
        return problemResponse(rateLimitedProblem, { 'Retry-After': '2' });
      }
      return HttpResponse.json(groceries);
    }),
  );

  const screen = await renderWithApi(
    <>
      <RateLimitBanner />
      <NotesProbe />
    </>,
    { retryDelay: 'real' },
  );

  await expect
    .element(screen.getByRole('status'))
    .toHaveTextContent('Too many requests. Trying again in 2s…');
  await expect
    .element(screen.getByRole('status'))
    .toHaveTextContent('Too many requests. Trying again in 1s…');
  await expect.element(screen.getByText('Groceries')).toBeVisible();
  await expect.element(screen.getByRole('status')).not.toBeInTheDocument();
});

test('shows the countdown banner during route navigation and clears once recovered', async ({
  api,
}) => {
  let attempt = 0;
  api.use(
    handleListNotes(() => {
      attempt += 1;
      if (attempt === 1) {
        return problemResponse(rateLimitedProblem, { 'Retry-After': '2' });
      }
      return HttpResponse.json(groceries);
    }),
  );

  const screen = await renderApp('/notes/import', { retryDelay: 'real' });
  await screen.getByRole('link', { name: 'Back to Notes' }).click();

  await expect
    .element(screen.getByRole('status'))
    .toMatchTextContent(/Too many requests\. Trying again in [12]s…/);
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
  await expect.element(screen.getByRole('status')).not.toBeInTheDocument();
});

test('renders the rate-limit countdown in Vietnamese', async ({ api }) => {
  setTestLocale('vi');
  let attempt = 0;
  api.use(
    handleListNotes(() => {
      attempt += 1;
      if (attempt === 1) {
        return problemResponse(rateLimitedProblem, { 'Retry-After': '2' });
      }
      return HttpResponse.json(groceries);
    }),
  );

  const screen = await renderWithApi(
    <>
      <RateLimitBanner />
      <NotesProbe />
    </>,
    { retryDelay: 'real' },
  );

  await expect
    .element(screen.getByRole('status'))
    .toHaveTextContent('Quá nhiều yêu cầu. Đang thử lại sau 2 giây…');
  await expect.element(screen.getByText('Groceries')).toBeVisible();
});
