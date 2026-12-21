import { beforeAll, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, readlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { z } from 'zod';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCOPES: ReadonlySet<string> = new Set(['scope:web', 'scope:api', 'scope:shared']);
const TYPES: ReadonlySet<string> = new Set([
  'type:app',
  'type:feature',
  'type:data-access',
  'type:ui',
  'type:util',
]);
const NX_TIMEOUT_MS = 60_000;

const graphSchema = z.object({
  graph: z.object({
    nodes: z.record(
      z.string(),
      z.object({ data: z.object({ root: z.string(), tags: z.array(z.string()) }) }),
    ),
  }),
});

interface Project {
  readonly name: string;
  readonly root: string;
  readonly tags: readonly string[];
}

async function readProjects(): Promise<Project[]> {
  const dir = await mkdtemp(join(tmpdir(), 'c3-graph-'));
  try {
    const file = join(dir, 'graph.json');
    const proc = Bun.spawn([join(REPO_ROOT, 'node_modules/.bin/nx'), 'graph', `--file=${file}`], {
      cwd: REPO_ROOT,
      env: { ...process.env, NX_DAEMON: 'false' },
      stdout: 'ignore',
      stderr: 'inherit',
    });
    expect(await proc.exited).toBe(0);
    const { graph } = graphSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    return Object.entries(graph.nodes).map(([name, { data }]) => ({
      name,
      root: data.root,
      tags: data.tags,
    }));
  } finally {
    await rm(dir, { recursive: true });
  }
}

let projects: Project[];
beforeAll(async () => {
  projects = await readProjects();
}, NX_TIMEOUT_MS);

test('every project has one scope and one type', () => {
  const mistagged = projects.filter(({ tags }) => {
    const scopes = tags.filter((tag) => tag.startsWith('scope:'));
    const types = tags.filter((tag) => tag.startsWith('type:'));
    return !(
      scopes.length === 1 &&
      types.length === 1 &&
      scopes.every((tag) => SCOPES.has(tag)) &&
      types.every((tag) => TYPES.has(tag))
    );
  });
  expect(projects.map(({ name }) => name)).toContain('api');
  expect(mistagged).toEqual([]);
});

test('the root and every app have an AGENTS.md that CLAUDE.md links to', async () => {
  const folders = [
    '.',
    ...projects.map(({ root }) => root).filter((root) => root.startsWith('apps/')),
  ];
  const broken = await Promise.all(
    folders.map(async (folder) => {
      const guide = await readFile(join(REPO_ROOT, folder, 'AGENTS.md'), 'utf8').catch(() => '');
      const link = await readlink(join(REPO_ROOT, folder, 'CLAUDE.md')).catch(() => '');
      return guide && link === 'AGENTS.md' ? [] : [folder];
    }),
  );
  expect(broken.flat()).toEqual([]);
});

test('every agent skill has valid frontmatter, is linked from .claude/skills and is listed in AGENTS.md', async () => {
  expect(await readlink(join(REPO_ROOT, '.claude/skills'))).toBe('../.agents/skills');

  const skillsDir = join(REPO_ROOT, '.agents/skills');
  const entries = (await readdir(skillsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
  expect(entries.length).toBeGreaterThan(0);

  const agentsMd = await readFile(join(REPO_ROOT, 'AGENTS.md'), 'utf8');
  const problems = await Promise.all(
    entries.map(async (skill) => {
      const issues: string[] = [];
      const content = await readFile(join(skillsDir, skill, 'SKILL.md'), 'utf8').catch(() => '');
      const match = /^---\n([\s\S]*?)\n---\n/.exec(content);
      const frontmatter = match?.[1] ?? '';
      const name = /^name:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim();
      const description = /^description:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim();
      if (name !== skill) {
        issues.push(`${skill}: frontmatter name "${name ?? ''}" must match folder name`);
      }
      if (!description) {
        issues.push(`${skill}: frontmatter description is required`);
      }
      if (!agentsMd.includes(`\`${skill}\``)) {
        issues.push(`${skill}: not listed in AGENTS.md`);
      }
      return issues;
    }),
  );
  expect(problems.flat()).toEqual([]);
});
