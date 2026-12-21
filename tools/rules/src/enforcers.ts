import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

import { listRunningTests } from './running-tests';

/** Says what is wrong with an enforcer, or nothing when it exists and can fail a pull request. */
export type CheckEnforcer = (enforcer: string) => Promise<string | undefined>;

const OXLINT = resolve(import.meta.dir, '../../../node_modules/.bin/oxlint');

const severitySchema = z.union([z.string(), z.tuple([z.string()]).rest(z.unknown())]);
const ruleMapSchema = z.record(z.string(), severitySchema).default({});
const oxlintConfigSchema = z.object({
  rules: ruleMapSchema,
  overrides: z.array(z.object({ rules: ruleMapSchema })).default([]),
});
const eslintConfigSchema = z.object({
  default: z.array(z.object({ files: z.unknown().optional(), rules: ruleMapSchema })),
});
const workflowSchema = z.object({
  on: z.union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())]),
  jobs: z.record(
    z.string(),
    z.object({
      'continue-on-error': z.unknown().optional(),
      steps: z
        .array(
          z.object({ name: z.string().optional(), 'continue-on-error': z.unknown().optional() }),
        )
        .default([]),
    }),
  ),
});

type RuleMap = z.infer<typeof ruleMapSchema>;

export function createEnforcerCheck(root: string): CheckEnforcer {
  const checkByKind: Readonly<Record<string, (name: string) => Promise<string | undefined>>> = {
    oxlint: createOxlintCheck(root),
    eslint: createEslintCheck(root),
    test: (name) => checkTest(root, name),
    ci: createCiCheck(root),
  };
  return async (enforcer) => {
    if (enforcer === 'manual') {
      return undefined;
    }
    const colon = enforcer.indexOf(':');
    const check = checkByKind[enforcer.slice(0, Math.max(colon, 0))];
    return check
      ? check(enforcer.slice(colon + 1))
      : `unknown kind; use ${Object.keys(checkByKind).join(', ')} or manual`;
  };
}

function isOn(severity: RuleMap[string] | undefined): boolean {
  const level = Array.isArray(severity) ? severity[0] : severity;
  return level !== undefined && level !== 'off' && level !== 'allow';
}

function createOxlintCheck(root: string): CheckEnforcer {
  const enabledRules = once(async () => {
    const proc = Bun.spawn([OXLINT, '--print-config'], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    if ((await proc.exited) !== 0) {
      throw new Error(`oxlint --print-config failed: ${stdout}${stderr}`);
    }
    const config = oxlintConfigSchema.parse(JSON.parse(stdout));
    const ruleMaps = [config.rules, ...config.overrides.map(({ rules }) => rules)];
    return new Set(
      ruleMaps.flatMap((rules) => Object.keys(rules).filter((name) => isOn(rules[name]))),
    );
  });
  return async (name) =>
    // oxlint prints its ESLint core rules without the prefix the config may give them.
    (await enabledRules()).has(name.replace(/^eslint\//, ''))
      ? undefined
      : 'no such rule is on in .oxlintrc.jsonc';
}

function createEslintCheck(root: string): CheckEnforcer {
  const ruleMaps = once(async () => {
    const module: unknown = await import(pathToFileURL(join(root, 'eslint.config.mjs')).href);
    return eslintConfigSchema.parse(module).default;
  });
  return async (name) => {
    const entries = (await ruleMaps()).filter(({ rules }) => name in rules);
    const lastGlobal = entries.findLastIndex(({ files }) => files === undefined);
    // An entry without `files` replaces what every entry before it said.
    return entries.slice(Math.max(lastGlobal, 0)).some(({ rules }) => isOn(rules[name]))
      ? undefined
      : 'no such rule is on in eslint.config.mjs';
  };
}

async function checkTest(root: string, name: string): Promise<string | undefined> {
  const hash = name.indexOf('#');
  if (hash === -1) {
    return 'name one test, as test:<path>#<test name>';
  }
  const path = name.slice(0, hash);
  const source = await readFile(join(root, path), 'utf8').catch(() => null);
  if (source === null) {
    return `no file ${path}`;
  }
  return listRunningTests(path, source).has(name.slice(hash + 1))
    ? undefined
    : `no test with that name runs in ${path}`;
}

function createCiCheck(root: string): CheckEnforcer {
  const pullRequestWorkflows = once(async () => {
    const dir = join(root, '.github/workflows');
    const files = (await readdir(dir)).filter((file) => /\.ya?ml$/.test(file));
    const workflows = await Promise.all(
      files.map(async (file) =>
        workflowSchema.parse(Bun.YAML.parse(await readFile(join(dir, file), 'utf8'))),
      ),
    );
    return workflows.filter(({ on }) =>
      typeof on === 'string' || Array.isArray(on)
        ? on.includes('pull_request')
        : 'pull_request' in on,
    );
  });
  return async (name) => {
    const [jobId = '', ...rest] = name.split('#');
    const stepName = rest.join('#');
    const job = (await pullRequestWorkflows()).map(({ jobs }) => jobs[jobId]).find(Boolean);
    if (!job) {
      return `no workflow runs a job "${jobId}" on pull requests`;
    }
    const step = job.steps.find((candidate) => candidate.name === stepName);
    if (stepName && !step) {
      return `job "${jobId}" has no step "${stepName}"`;
    }
    return job['continue-on-error'] || step?.['continue-on-error']
      ? 'it cannot fail the build (continue-on-error)'
      : undefined;
  };
}

function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loaded: Promise<T> | undefined;
  return async () => {
    loaded ??= load();
    return loaded;
  };
}
