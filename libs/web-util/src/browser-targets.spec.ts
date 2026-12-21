import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { build } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { browserTargets } from './vite';

let folder: string;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'browser-targets-'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

/** browserslist remembers the config of a folder, so each project gets a new one. */
async function projectFor(...queries: string[]): Promise<string> {
  const project = await mkdtemp(join(folder, 'project-'));
  await writeFile(join(project, 'main.js'), 'document.title ??= "C3";');
  await writeFile(join(project, 'package.json'), JSON.stringify({ browserslist: queries }));
  return project;
}

async function buildFor(...queries: string[]): Promise<string> {
  const project = await projectFor(...queries);
  const result = await build({
    root: project,
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      target: browserTargets(project),
      rolldownOptions: { input: join(project, 'main.js') },
    },
  });
  const [bundle] = [result].flat();
  if (bundle === undefined || !('output' in bundle)) {
    throw new Error('Vite built nothing');
  }
  return bundle.output[0].code;
}

test('the build keeps syntax the listed browsers know and rewrites the rest', async () => {
  // Chrome has `??=` since 85.
  expect(await buildFor('chrome 85')).toContain('??=');
  expect(await buildFor('chrome 84', 'chrome 120')).not.toContain('??=');
});

test('names the oldest listed version of each browser', async () => {
  const project = await projectFor('chrome 120-125', 'safari 17.5-18.0', 'ios_saf 17.5-17.7');
  expect(browserTargets(project)).toEqual(['chrome120', 'ios17.5', 'safari17.5']);
});

test('refuses a browser Vite cannot build for', async () => {
  const project = await projectFor('chrome 120', 'op_mini all');
  expect(() => browserTargets(project)).toThrow('op_mini');
});
