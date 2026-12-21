import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from 'vitest';

const COMPONENTS_DIR = join(import.meta.dirname, 'components');

test('every UI component has a Storybook story', async () => {
  const entries = await readdir(COMPONENTS_DIR);
  const components = entries
    .filter(
      (file) =>
        file.endsWith('.tsx') && !file.endsWith('.stories.tsx') && !file.endsWith('.spec.tsx'),
    )
    .map((file) => file.slice(0, -'.tsx'.length))
    .toSorted();

  const stories = new Set(
    entries
      .filter((file) => file.endsWith('.stories.tsx'))
      .map((file) => file.slice(0, -'.stories.tsx'.length)),
  );

  expect(components.length).toBeGreaterThan(0);
  const missing = components.filter((name) => !stories.has(name));
  expect(
    missing,
    'every component in libs/web-ui/src/components needs a sibling *.stories.tsx',
  ).toEqual([]);
});
