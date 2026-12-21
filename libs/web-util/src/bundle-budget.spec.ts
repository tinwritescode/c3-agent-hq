import { describe, expect, test } from 'vitest';

import { type BundleReport, checkBudgets, type RouteManifest } from './bundle-budget';

const KB = 1000;

/** An entry of 160 kB with a 5 kB stylesheet, a notes page of 10 kB and an editor of 60 kB. */
const report: BundleReport = {
  'assets/index.js': {
    gzip: 160 * KB,
    stylesheets: ['assets/app.css'],
    packages: { 'react-dom': 100 * KB, zod: 40 * KB, 'apps/web': 20 * KB },
  },
  'assets/app.css': { gzip: 5 * KB, stylesheets: [], packages: { 'assets/app.css': 5 * KB } },
  'assets/notes.js': {
    gzip: 10 * KB,
    stylesheets: [],
    packages: { 'libs/web-feature-notes': 8 * KB, zod: 2 * KB },
  },
  'assets/editor.js': {
    gzip: 60 * KB,
    stylesheets: [],
    packages: { '@acme/editor-core': 45 * KB, '@acme/editor-react': 15 * KB },
  },
};

const manifest: RouteManifest = {
  __root__: { children: ['/', '/notes'], preloads: ['/assets/index.js'] },
  '/notes': { children: ['/notes/', '/notes/$id'], preloads: ['/assets/notes.js'] },
  '/notes/$id': { preloads: ['/assets/editor.js', '/assets/notes.js'] },
};

function check(budgets: Partial<Parameters<typeof checkBudgets>[0]['budgets']>) {
  return checkBudgets({
    manifest,
    report,
    budgets: { base: 500, packages: {}, routes: {}, ...budgets },
  });
}

describe('checkBudgets', () => {
  test('a route costs the shared entry, its parents and its own files, each once', () => {
    expect(check({}).sizes).toEqual({
      __root__: 165 * KB,
      '/': 165 * KB,
      '/notes': 175 * KB,
      '/notes/': 175 * KB,
      '/notes/$id': 235 * KB,
    });
  });

  test('names a route over the base budget, its size, its budget and what is in it', () => {
    expect(check({ base: 200 }).failures).toEqual([
      [
        '/notes/$id downloads 235.0 kB; its budget is 200 kB. Largest contributors:',
        '   100.0 kB  react-dom',
        '    45.0 kB  @acme/editor-core',
        '    42.0 kB  zod',
        '    20.0 kB  apps/web',
        '    15.0 kB  @acme/editor-react',
        '     8.0 kB  libs/web-feature-notes',
        '     5.0 kB  assets/app.css',
      ].join('\n'),
    ]);
  });

  test('a planned package adds what it weighs, only for the routes that download it', () => {
    const budgets = { base: 170, packages: { '@acme': 70, '@sentry': 50 } };
    // Without @acme, /notes/$id downloads 175 kB. The 10 kB @acme leaves unused hide nothing.
    expect(check(budgets).failures.map(firstLine)).toEqual([
      '/notes downloads 175.0 kB; its budget is 170 kB. Largest contributors:',
      '/notes/ downloads 175.0 kB; its budget is 170 kB. Largest contributors:',
      '/notes/$id downloads 235.0 kB; its budget is 230.0 kB (170 + 60.0 for @acme). Largest contributors:',
    ]);
  });

  test('a planned package may not outgrow its allowance', () => {
    expect(check({ base: 180, packages: { '@acme': 50 } }).failures.map(firstLine)).toEqual([
      '/notes/$id downloads 235.0 kB; its budget is 230.0 kB (180 + 50.0 for @acme). Largest contributors:',
    ]);
  });

  test('a route can have a budget of its own', () => {
    expect(check({ base: 200, routes: { '/notes/$id': 240 } }).failures).toEqual([]);
    expect(check({ base: 200, routes: { '/': 160 } }).failures.map(firstLine)).toEqual([
      '/ downloads 165.0 kB; its budget is 160 kB. Largest contributors:',
      '/notes/$id downloads 235.0 kB; its budget is 200 kB. Largest contributors:',
    ]);
  });

  test('a budget for a route that does not exist is a mistake', () => {
    expect(check({ routes: { '/note': 300 } }).failures).toEqual([
      'There is no route /note. Routes: /, /notes, /notes/, /notes/$id, __root__',
    ]);
  });

  test('a file the report does not know means the two are from different builds', () => {
    const newer = { ...manifest, '/new': { preloads: ['/assets/new.js'] } };
    expect(() =>
      checkBudgets({ manifest: newer, report, budgets: { base: 500, packages: {}, routes: {} } }),
    ).toThrow('/assets/new.js');
  });
});

function firstLine(text: string): string | undefined {
  return text.split('\n')[0];
}
