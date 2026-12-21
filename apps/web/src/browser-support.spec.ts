import { resolve } from 'node:path';

import { browserTargets } from '@c3/web-util/vite';
import { resolveConfig } from 'vite';
import { expect, test } from 'vitest';

import { browserslist } from '../package.json';

const project = resolve(import.meta.dirname, '..');

test('scripts and styles are built for the browsers of Baseline widely available', async () => {
  expect(browserslist).toEqual(['baseline widely available']);

  const { environments } = await resolveConfig({ root: project }, 'build');
  const targets = browserTargets(project);
  expect(environments['client']?.build).toMatchObject({ target: targets, cssTarget: targets });
});
