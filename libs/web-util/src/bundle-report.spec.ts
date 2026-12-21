import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { build } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { type BundleReport, bundleReportSchema } from './bundle-budget';
import { bundleReport } from './bundle-report';

/** Text that gzip cannot shrink much, so a package has the weight its length suggests. */
function noise(length: number): string {
  let seed = 7;
  return Array.from({ length }, () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return String.fromCodePoint(97 + (seed % 26));
  }).join('');
}

const FILES = {
  'package.json': '{ "name": "workspace", "workspaces": ["apps/*", "libs/*"] }',
  'apps/shop/package.json': '{ "name": "shop" }',
  'apps/shop/main.js': `
    import css from './app.css?url';
    import { heavy } from '@acme/heavy';
    import { light } from 'light';
    import { price } from '../../libs/money/src/price.js';
    document.title = [css, heavy, light, price].join();
    import('./later.js');`,
  'apps/shop/later.js': `import { late } from 'late'; document.title = late;`,
  'apps/shop/app.css': `body { color: rebeccapurple }`,
  'libs/money/src/price.js': `export const price = ${JSON.stringify(noise(900))};`,
  'node_modules/@acme/heavy/package.json': '{ "name": "@acme/heavy", "main": "index.js" }',
  'node_modules/@acme/heavy/index.js': `export const heavy = ${JSON.stringify(noise(18_000))};`,
  'node_modules/light/package.json': '{ "name": "light", "main": "index.js" }',
  'node_modules/light/index.js': `export const light = ${JSON.stringify(noise(1800))};`,
  'node_modules/late/package.json': '{ "name": "late", "main": "index.js" }',
  'node_modules/late/index.js': `export const late = 'late';`,
};

let workspace: string;
let report: BundleReport;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'bundle-report-'));
  await Promise.all(
    Object.entries(FILES).map(async ([name, content]) => {
      await mkdir(dirname(join(workspace, name)), { recursive: true });
      await writeFile(join(workspace, name), content);
    }),
  );
  const root = join(workspace, 'apps/shop');
  await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [bundleReport('dist/bundle-report.json')],
    build: {
      outDir: 'public',
      assetsInlineLimit: 0,
      rolldownOptions: { input: join(root, 'main.js') },
    },
  });
  report = bundleReportSchema.parse(
    JSON.parse(await readFile(join(root, 'dist/bundle-report.json'), 'utf8')),
  );
});

afterAll(() => rm(workspace, { recursive: true, force: true }));

function fileNamed(name: string) {
  const file = Object.entries(report).find(([path]) => path.startsWith(`assets/${name}-`));
  if (file === undefined) {
    throw new Error(`No ${name} in ${Object.keys(report).join(', ')}`);
  }
  return { path: file[0], ...file[1] };
}

test('reports the gzip size of each script and stylesheet as it was written', async () => {
  for (const { path, gzip } of [fileNamed('main'), fileNamed('later'), fileNamed('app')]) {
    const written = await readFile(join(workspace, 'apps/shop/public', path));
    expect(gzip).toBe(gzipSync(written).length);
  }
});

test('a script names the stylesheet it links by URL', () => {
  expect(fileNamed('main').stylesheets).toEqual([fileNamed('app').path]);
  expect(fileNamed('later').stylesheets).toEqual([]);
});

test('divides a script over npm packages and workspace projects', () => {
  const { gzip, packages } = fileNamed('main');
  const heaviest = Object.entries(packages).toSorted(([, a], [, b]) => b - a);
  expect(heaviest.map(([name]) => name).slice(0, 2)).toEqual(['@acme/heavy', 'light']);
  expect(packages).toHaveProperty('libs/money');
  expect(packages).toHaveProperty('apps/shop');
  expect(packages).not.toHaveProperty('late');

  const total = heaviest.reduce((sum, [, bytes]) => sum + bytes, 0);
  expect(total).toBeCloseTo(gzip, 0);
  // Ten times the text of `light`.
  expect((packages['@acme/heavy'] ?? 0) / gzip).toBeGreaterThan(0.75);
});
