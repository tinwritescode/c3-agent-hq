import { beforeAll, describe, expect, test } from 'bun:test';
import { basename, resolve } from 'node:path';

import { z } from 'zod';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const FIXTURES = 'tools/oxc/test/fixtures';

// One run lints every fixture: starting a linter per test takes too long on a CI runner.
const LINT_TIMEOUT_MS = 60_000;

const oxlintReport = z.object({
  diagnostics: z.array(z.object({ code: z.string(), filename: z.string() })),
});
const eslintReport = z.array(
  z.object({
    filePath: z.string(),
    messages: z.array(z.object({ ruleId: z.string().nullable() })),
  }),
);

async function run(args: readonly string[]): Promise<unknown> {
  const proc = Bun.spawn(['bunx', ...args], { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  await proc.exited;
  if (!out.trim()) {
    throw new Error(`${args.join(' ')} printed no report: ${err}`);
  }
  return JSON.parse(out);
}

describe('repo oxlint config', () => {
  let diagnostics: z.infer<typeof oxlintReport>['diagnostics'];

  beforeAll(async () => {
    const report = await run(['oxlint', '--no-ignore=config', '--format=json', FIXTURES]);
    ({ diagnostics } = oxlintReport.parse(report));
  }, LINT_TIMEOUT_MS);

  test.each([
    ['type-aware rules', 'type-aware.ts', 'typescript(no-floating-promises)'],
    ['type-aware rules', 'type-aware.ts', 'typescript(no-unsafe-return)'],
    ['TypeScript rules', 'type-aware.ts', 'typescript(no-explicit-any)'],
    ['React rules', 'react.tsx', 'react(jsx-key)'],
    ['React Hooks rules', 'react.tsx', 'react-hooks(rules-of-hooks)'],
    ['React Compiler rules', 'react.tsx', 'react(immutability)'],
    ['JSX a11y rules', 'react.tsx', 'jsx-a11y(alt-text)'],
    ['import rules', 'self-import.ts', 'import(no-self-import)'],
    ['promise rules', 'promise.ts', 'promise(param-names)'],
    ['Vitest rules', 'focused-test.ts', 'vitest(no-focused-tests)'],
    ['TanStack Query plugin', 'tanstack-query.tsx', '@tanstack/query(exhaustive-deps)'],
    [
      'TanStack Router plugin',
      'tanstack-router.tsx',
      '@tanstack/router(create-route-property-order)',
    ],
    ['local rules', 'disable-without-reason.ts', 'c3(require-disable-reason)'],
    ['local rules', 'hand-written-contract.ts', 'c3(no-hand-written-contract)'],
    ['local rules', 'domain-imports-nest.ts', 'c3(slice-layers)'],
    ['local rules', 'direct-feature-flag-sdk.ts', 'c3(no-direct-feature-flag-sdk)'],
    ['local rules', 'env-elsewhere.ts', 'c3(no-env-outside-module)'],
    ['local rules', 'hardcoded-string.tsx', 'c3(no-hardcoded-strings)'],
    ['local rules', 'hardcoded-string.tsx', 'c3(no-unlocalized-link)'],
    ['local rules', 'text-at-module-scope.ts', 'c3(locale-at-render)'],
    ['local rules', 'route-with-state.tsx', 'c3(route-files-compose)'],
    ['observability rules', 'direct-sentry-web.ts', 'eslint(no-restricted-imports)'],
    ['observability rules', 'direct-sentry-api.ts', 'eslint(no-restricted-imports)'],
    ['web E2E rules', 'unwatched-browser.ts', 'eslint(no-restricted-imports)'],
    ['web E2E rules', 'unwatched-browser.ts', 'eslint(no-restricted-properties)'],
    ['Nx module boundaries', 'module-boundaries.ts', '@nx(enforce-module-boundaries)'],
  ])('%s report %s as %s', (_name, fixture, rule) => {
    const reported = diagnostics.filter(({ filename }) => basename(filename) === fixture);
    expect(reported.map(({ code }) => code)).toContain(rule);
  });
});

describe('ESLint fallback config', () => {
  let files: z.infer<typeof eslintReport>;

  beforeAll(async () => {
    files = eslintReport.parse(await run(['eslint', '--no-ignore', '--format=json', FIXTURES]));
  }, LINT_TIMEOUT_MS);

  test.each([
    ['tanstack-query.tsx', '@tanstack/query/no-void-query-fn'],
    ['tanstack-router.tsx', '@tanstack/router/prefer-structural-sharing'],
  ])('reports only the type-aware TanStack rule in %s', (fixture, rule) => {
    const messages = files.find(({ filePath }) => basename(filePath) === fixture)?.messages;
    expect(messages?.map(({ ruleId }) => ruleId)).toEqual([rule]);
  });
});
