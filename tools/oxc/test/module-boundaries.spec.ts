import { beforeAll, describe, expect, test } from 'bun:test';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { z } from 'zod';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCOPES = ['web', 'api', 'shared'] as const;
const TYPES = ['app', 'feature', 'data-access', 'ui', 'util'] as const;
const PROJECTS = SCOPES.flatMap((scope) => TYPES.map((type) => ({ scope, type })));
const LINT_TIMEOUT_MS = 60_000;

type Project = (typeof PROJECTS)[number];

const nameOf = ({ scope, type }: Project): string => `${scope}-${type}`;

const oxlintReport = z.object({
  diagnostics: z.array(
    z.object({
      code: z.string(),
      filename: z.string(),
      labels: z.array(z.object({ span: z.object({ line: z.number() }) })).min(1),
    }),
  ),
});

async function run(cwd: string, command: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn([join(REPO_ROOT, 'node_modules/.bin', command), ...args], {
    cwd,
    env: { ...process.env, NX_DAEMON: 'false', NX_CACHE_DIRECTORY: join(cwd, '.nx/cache') },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const stdout = await new Response(proc.stdout).text();
  await proc.exited;
  return stdout;
}

/**
 * Lints a throwaway workspace under the repo's own config. It has one project per scope and type,
 * and each imports every other. Returns the rejected imports as `<from> -> <to>`.
 */
async function lintEveryImport(): Promise<ReadonlySet<string>> {
  // Nx compares real paths, and macOS links its temp folder.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'c3-boundaries-')));
  try {
    await Promise.all([
      symlink(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules')),
      symlink(join(REPO_ROOT, 'tools'), join(root, 'tools')),
      copyFile(join(REPO_ROOT, '.oxlintrc.jsonc'), join(root, '.oxlintrc.jsonc')),
      writeFile(join(root, 'nx.json'), '{ "neverConnectToCloud": true }'),
      writeFile(join(root, 'package.json'), '{ "name": "boundaries", "private": true }'),
      writeFile(join(root, '.nxignore'), 'tools\n'),
      writeFile(
        join(root, 'tsconfig.base.json'),
        '{ "compilerOptions": { "paths": { "@fixture/*": ["./projects/*/index.ts"] } } }',
      ),
    ]);
    for (const project of PROJECTS) {
      const dir = join(root, 'projects', nameOf(project));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'index.ts'), 'export const value = 1;\n');
      await writeFile(
        join(dir, 'project.json'),
        JSON.stringify({
          name: nameOf(project),
          projectType: project.type === 'app' ? 'application' : 'library',
          tags: [`scope:${project.scope}`, `type:${project.type}`],
        }),
      );
    }
    // The graph is saved before the imports exist, or Nx reports them as cycles instead.
    await run(root, 'nx', 'show', 'projects');
    for (const project of PROJECTS) {
      await writeFile(
        join(root, 'projects', nameOf(project), 'imports.ts'),
        PROJECTS.map((target) => `import '@fixture/${nameOf(target)}';\n`).join(''),
      );
    }

    const report = oxlintReport.parse(
      JSON.parse(await run(root, 'oxlint', '--format=json', 'projects')),
    );
    return new Set(
      report.diagnostics
        .filter(({ code }) => code === '@nx(enforce-module-boundaries)')
        .flatMap(({ filename, labels }) => {
          const target = PROJECTS[(labels[0]?.span.line ?? 0) - 1];
          return target ? [`${filename.split('/').at(-2)} -> ${nameOf(target)}`] : [];
        }),
    );
  } finally {
    await rm(root, { recursive: true });
  }
}

/** The matrix people read: `scope:web` to the tags it may import. */
async function readDocumentedMatrix(): Promise<ReadonlyMap<string, readonly string[]>> {
  const markdown = await readFile(join(REPO_ROOT, 'docs/rules/workspace.md'), 'utf8');
  const section = markdown.split('\n## module-boundaries\n')[1]?.split('\n## ')[0] ?? '';
  const rows = section.matchAll(/^\| `([^`]+)` *\| (.+) \|$/gm);
  return new Map(
    Array.from(rows, ([, from = '', targets = '']) => [
      from,
      Array.from(targets.matchAll(/`([^`]+)`/g), (match) => match[1] ?? ''),
    ]),
  );
}

describe('module boundaries', () => {
  let rejected: ReadonlySet<string>;
  let matrix: ReadonlyMap<string, readonly string[]>;
  beforeAll(async () => {
    [rejected, matrix] = await Promise.all([lintEveryImport(), readDocumentedMatrix()]);
  }, LINT_TIMEOUT_MS);

  test('the documented matrix has a row for every tag', () => {
    expect([...matrix.keys()]).toEqual([
      ...SCOPES.map((scope) => `scope:${scope}`),
      ...TYPES.map((type) => `type:${type}`),
    ]);
  });

  test('a UI library cannot import data access', () => {
    expect(rejected).toContain('web-ui -> web-data-access');
    expect(rejected).not.toContain('web-feature -> web-data-access');
  });

  test('the web app cannot import the API', () => {
    expect(rejected).toContain('web-app -> api-util');
    expect(rejected).not.toContain('web-app -> shared-util');
  });

  test.each(PROJECTS.map((project) => [nameOf(project), project] as const))(
    '%s imports follow docs/rules/workspace.md',
    (from, { scope, type }) => {
      const others = PROJECTS.filter((target) => nameOf(target) !== from);
      const expected = others.filter(
        (target) =>
          !matrix.get(`scope:${scope}`)?.includes(`scope:${target.scope}`) ||
          !matrix.get(`type:${type}`)?.includes(`type:${target.type}`),
      );
      expect(others.map(nameOf).filter((to) => rejected.has(`${from} -> ${to}`))).toEqual(
        expected.map(nameOf),
      );
    },
  );
});
