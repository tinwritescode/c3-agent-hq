import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

/** Formats source text the way `bun run fmt` would format that path. */
async function format(path: string, source: string): Promise<string> {
  const proc = Bun.spawn(['bunx', 'oxfmt', '--stdin-filepath', path], {
    cwd: REPO_ROOT,
    stdin: new Blob([source]),
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const out = await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(0);
  return out;
}

test('sorts imports: Node built-ins, packages, then relative files', async () => {
  const sorted = await format(
    'apps/api/src/example.ts',
    [
      `import { config } from './config';`,
      `import { z } from 'zod';`,
      `import { resolve } from 'node:path';`,
      `import { app } from '../app';`,
      ``,
    ].join('\n'),
  );
  expect(sorted.split('\n').filter((line) => line.startsWith('import'))).toEqual([
    `import { resolve } from 'node:path';`,
    `import { z } from 'zod';`,
    `import { app } from '../app';`,
    `import { config } from './config';`,
  ]);
});

test('keeps reflect-metadata first, because Nest decorators need it loaded', async () => {
  const sorted = await format(
    'apps/api/src/example.ts',
    `import 'reflect-metadata';\nimport { resolve } from 'node:path';\nimport { Module } from '@nestjs/common';\n`,
  );
  expect(sorted.startsWith(`import 'reflect-metadata';`)).toBe(true);
});

test('sorts Tailwind classes in className and in cn()', async () => {
  const sorted = await format(
    'apps/web/src/example.tsx',
    `export const a = <p className="text-sm p-4 flex" />;\nexport const b = cn('text-sm p-4 flex');\n`,
  );
  expect(sorted).toContain(`className="flex p-4 text-sm"`);
  expect(sorted).toContain(`cn('flex p-4 text-sm')`);
});
