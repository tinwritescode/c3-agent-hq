import { handleListNotes } from '@c3/api-contract/msw';
import { aNote, aNotePage, test } from '@c3/web-data-access/testing';
import { expect } from 'vitest';

import { renderApp } from '../testing/render-app';

const groceries = aNotePage([aNote({ title: 'Groceries' })]);

test('a signed-out visitor is sent to sign in with a return path', async ({ api }) => {
  // No MSW handler yet: the beforeLoad guard must redirect before the loader calls the API.
  const screen = await renderApp('/notes', { signedIn: false });
  await expect.element(screen.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();

  api.use(handleListNotes({ body: groceries }));
  await screen.getByRole('button', { name: 'Sign in' }).click();
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('a signed-out Vietnamese visitor stays in Vietnamese through sign in', async ({ api }) => {
  const screen = await renderApp('/vi/notes', { signedIn: false });
  await expect.element(screen.getByRole('heading', { name: 'Đăng nhập vào C3' })).toBeVisible();

  api.use(handleListNotes({ body: groceries }));
  await screen.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect.element(screen.getByRole('heading', { name: 'Ghi chú', exact: true })).toBeVisible();
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('an external redirect parameter falls back to Notes after signing in', async ({ api }) => {
  api.use(handleListNotes({ body: groceries }));
  const screen = await renderApp('/sign-in?redirect=https://evil.example/steal', {
    signedIn: false,
  });
  await expect.element(screen.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();

  await screen.getByRole('button', { name: 'Sign in' }).click();
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('signing out sends the Owner back to sign in', async ({ api }) => {
  api.use(handleListNotes({ body: groceries }));
  const screen = await renderApp('/notes');
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();

  await screen.getByRole('button', { name: 'Sign out' }).click();
  await expect.element(screen.getByRole('heading', { name: 'Sign in to C3' })).toBeVisible();
});

test('an already signed-in Owner opening /sign-in goes straight to Notes', async ({ api }) => {
  api.use(handleListNotes({ body: groceries }));
  const screen = await renderApp('/sign-in', { signedIn: true });
  await expect.element(screen.getByRole('heading', { name: 'Groceries' })).toBeVisible();
});

test('Clerk mode renders Clerk SignIn with localized path and return URL', async () => {
  const screen = await renderApp('/vi/sign-in?redirect=%2Fnotes%3Fq%3Dmilk', {
    signedIn: false,
    authMode: 'clerk',
    ClerkSignIn: ({ path, redirectUrl }) => (
      <output data-testid="clerk-sign-in">{`${path} -> ${redirectUrl}`}</output>
    ),
  });
  await expect
    .element(screen.getByTestId('clerk-sign-in'))
    .toHaveTextContent('/vi/sign-in -> /vi/notes?q=milk');
});
