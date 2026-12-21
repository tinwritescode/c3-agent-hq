import { test } from '@c3/web-data-access/testing';
import { expect } from 'vitest';

import { renderApp } from '../testing/render-app';

test('an unknown address says so and leads back to the Notes', async () => {
  const screen = await renderApp('/nope');
  await expect.element(screen.getByRole('alert')).toMatchTextContent(/Page not found/);
  await expect
    .element(screen.getByRole('link', { name: 'Go to your Notes' }))
    .toHaveAttribute('href', '/notes');
});
