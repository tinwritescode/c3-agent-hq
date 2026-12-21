import { expect, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

import { z } from 'zod';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

const composeSchema = z.object({
  services: z.record(
    z.string(),
    z.object({
      build: z.unknown().optional(),
      container_name: z.string().optional(),
      environment: z.record(z.string(), z.unknown()).default({}),
      ports: z.array(z.string()).default([]),
    }),
  ),
});
const targetsSchema = z.object({ 'docker-build': z.unknown().optional() }).default({});
const projectSchema = z.object({ targets: targetsSchema });
const packageSchema = z.object({ nx: projectSchema });

const composeSource = await readFile(join(REPO_ROOT, 'docker-compose.yml'), 'utf8');
const services = Object.entries(composeSchema.parse(Bun.YAML.parse(composeSource)).services);

/** An app's targets, from its project.json or the `nx` field of its package.json. */
async function readTargets(folder: string): Promise<z.infer<typeof targetsSchema>> {
  const read = async (file: string): Promise<unknown> =>
    JSON.parse(await readFile(join(folder, file), 'utf8'));
  const files = await readdir(folder);
  return files.includes('project.json')
    ? projectSchema.parse(await read('project.json')).targets
    : packageSchema.parse(await read('package.json')).nx.targets;
}

test('every app but the E2E tests has a Dockerfile and a docker-build target', async () => {
  const entries = await readdir(join(REPO_ROOT, 'apps'), { withFileTypes: true });
  const apps = entries.filter((entry) => entry.isDirectory() && !entry.name.endsWith('-e2e'));
  const missing = await Promise.all(
    apps.map(async ({ name }) => {
      const folder = join(REPO_ROOT, 'apps', name);
      const dockerfile = await readFile(join(folder, 'Dockerfile'), 'utf8').catch(() => '');
      const targets = await readTargets(folder);
      return dockerfile && targets['docker-build'] ? [] : [name];
    }),
  );
  expect(apps.map(({ name }) => name)).toContain('web');
  expect(missing.flat()).toEqual([]);
});

test('compose publishes ports on this machine only, each set by a variable', () => {
  const ports = services.flatMap(([, { ports: published }]) => published);
  expect(ports).not.toEqual([]);
  expect(ports.filter((port) => !/^127\.0\.0\.1:\$\{\w+_PORT:-\d+\}:\d+$/.test(port))).toEqual([]);
});

test('every service compose builds declares itself local', () => {
  const ours = services.filter(([, { build }]) => build !== undefined);
  expect(ours.map(([service]) => service)).toContain('web');
  const others = ours.filter(([, { environment }]) => environment['APP_ENV'] !== 'development');
  expect(others.map(([service]) => service)).toEqual([]);
});

test('no compose service has a container_name', () => {
  const named = services.filter(([, { container_name: name }]) => name !== undefined);
  expect(named.map(([service]) => service)).toEqual([]);
});

test('.env.example lists every variable of docker-compose.yml', async () => {
  const example = parseEnv(await readFile(join(REPO_ROOT, '.env.example'), 'utf8'));
  // `$$NAME` belongs to the shell in the container, so it has no braces.
  const used = Array.from(composeSource.matchAll(/\$\{(\w+)/g), ([, name = '']) => name);
  expect(used).toContain('WEB_PORT');
  expect(used.filter((name) => !(name in example))).toEqual([]);
});
