import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const CLI = resolve(import.meta.dir, '../src/cli.ts');

/** A repo holding one of each enforcer kind, working or not. */
const FIXTURE_REPO: Readonly<Record<string, string>> = {
  '.oxlintrc.jsonc': JSON.stringify({
    categories: { correctness: 'error' },
    rules: { 'eslint/eqeqeq': 'error', 'eslint/no-debugger': 'off' },
    overrides: [{ files: ['web/**'], rules: { 'eslint/no-console': 'error' } }],
  }),
  'eslint.config.mjs': `export default [
    { rules: { 'query/on': 'error', 'query/off': 'off', 'query/taken-over': 'error' } },
    { rules: { 'query/taken-over': 'off' } },
  ];`,
  'apps/api/src/notes.spec.ts': `
    import { describe, test } from 'bun:test';
    test('reads notes', () => {});
    test.each([[1]])('case %s', () => {});
    test('reads, then writes', () => {});
    test.skip('skipped alone', () => {});
    describe.skip('paused', () => { test('skipped by its group', () => {}); });
    // test('only a comment', () => {});
  `,
  'apps/engine/export_test.go':
    'func TestExport(t *testing.T) {}\n// func TestGone(t *testing.T) {}\n',
  '.github/workflows/ci.yml': `
on: { pull_request: }
jobs:
  checks:
    steps:
      - { name: Drift, run: check }
      - { name: Advice, run: advise, continue-on-error: true }
  preview:
    continue-on-error: true
    steps: [{ name: Try, run: try }]
`,
  '.github/workflows/nightly.yml': `
on: { schedule: [{ cron: '0 0 * * *' }] }
jobs: { nightly: { steps: [{ name: Sweep, run: sweep }] } }
`,
};

// Each run starts processes, which is slow on a CI runner, so all cases of an outcome share one.
const GATE_TIMEOUT_MS = 60_000;

/** Runs the gate, as CI does, on the fixture repo plus these rule files. */
async function runGate(
  ruleFiles: Readonly<Record<string, string>>,
): Promise<{ exitCode: number; output: string }> {
  const root = await mkdtemp(join(tmpdir(), 'c3-rules-'));
  try {
    const files = Object.entries(FIXTURE_REPO).concat(
      Object.entries(ruleFiles).map(([name, text]) => [`docs/rules/${name}`, text]),
    );
    for (const [path, text] of files) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const proc = Bun.spawn(['bun', CLI, root], { stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { exitCode: await proc.exited, output: stdout + stderr };
  } finally {
    await rm(root, { recursive: true });
  }
}

const FENCE = '```';

function rule(slug: string, enforcer: string): string {
  return [
    `## ${slug}`,
    'Do the right thing.',
    '**Reason:** The wrong thing breaks.',
    `**Enforcer:** ${enforcer}`,
    '**Bad**',
    `${FENCE}ts\nwrong();\n${FENCE}`,
    '**Good**',
    `${FENCE}ts\nright();\n${FENCE}`,
    '',
  ].join('\n\n');
}

function topic(...rules: string[]): string {
  return `---\ntitle: Notes\n---\n\nIntro.\n\n${rules.join('\n')}`;
}

/** Gives every case its own topic file: `<prefix>-0.md`, `<prefix>-1.md`, and so on. */
function topicFiles(prefix: string, texts: readonly string[]): Record<string, string> {
  return Object.fromEntries(texts.map((text, index) => [`${prefix}-${index}.md`, text]));
}

const complete = rule('do-right', '`ci:checks`');

const REAL_ENFORCERS = [
  ['an oxlint rule turned on by name', '`oxlint:eslint/eqeqeq`'],
  ['an oxlint rule turned on by its category', '`oxlint:eslint/no-dupe-keys`'],
  ['an oxlint rule turned on for some files', '`oxlint:eslint/no-console`'],
  ['an ESLint rule', '`eslint:query/on`'],
  ['a TypeScript test', '`test:apps/api/src/notes.spec.ts#reads notes`'],
  ['a parameterised test', '`test:apps/api/src/notes.spec.ts#case %s`'],
  ['a test name with a comma', '`test:apps/api/src/notes.spec.ts#reads, then writes`'],
  ['a Go test', '`test:apps/engine/export_test.go#TestExport`'],
  ['a CI job', '`ci:checks`'],
  ['a CI step', '`ci:checks#Drift`'],
  ['several enforcers', '`ci:checks#Drift`, `eslint:query/on`'],
  ['manual', '`manual`'],
] as const;

const FAKE_ENFORCERS = [
  ['an unknown oxlint rule', 'oxlint:c3/not-written-yet'],
  ['an oxlint rule that is off', 'oxlint:eslint/no-debugger'],
  ['an unknown ESLint rule', 'eslint:query/missing'],
  ['an ESLint rule that is off', 'eslint:query/off'],
  ['an ESLint rule a later entry turns off', 'eslint:query/taken-over'],
  ['a missing test file', 'test:apps/api/src/gone.spec.ts#reads notes'],
  ['a missing test', 'test:apps/api/src/notes.spec.ts#writes notes'],
  ['a test named only in a comment', 'test:apps/api/src/notes.spec.ts#only a comment'],
  ['a skipped test', 'test:apps/api/src/notes.spec.ts#skipped alone'],
  ['a test in a skipped group', 'test:apps/api/src/notes.spec.ts#skipped by its group'],
  ['a test file without a test name', 'test:apps/api/src/notes.spec.ts'],
  ['a missing Go test', 'test:apps/engine/export_test.go#TestImport'],
  ['a commented-out Go test', 'test:apps/engine/export_test.go#TestGone'],
  ['a missing CI job', 'ci:deploy'],
  ['a missing CI step', 'ci:checks#Audit'],
  ['a CI job that cannot fail the build', 'ci:preview'],
  ['a CI step that cannot fail the build', 'ci:checks#Advice'],
  ['a CI job that pull requests do not run', 'ci:nightly'],
  ['an unknown kind', 'review:someone'],
] as const;

const MALFORMED_RULES = [
  ['no reason', complete.replace(/\*\*Reason.*/, ''), 'Reason'],
  ['no enforcer', complete.replace(/\*\*Enforcer.*/, ''), 'Enforcer'],
  ['prose for an enforcer', rule('do-right', 'the reviewer'), 'Enforcer'],
  ['manual beside an enforcer', rule('do-right', '`manual`, `ci:checks`'), 'manual'],
  ['no bad example', complete.replace('**Bad**', ''), 'Bad'],
  ['a good example without code', complete.slice(0, complete.lastIndexOf('```ts')), 'Good'],
  ['an id that is not kebab-case', rule('Do Right', '`ci:checks`'), 'kebab-case'],
  ['a repeated id', complete + complete, 'twice'],
] as const;

describe('on rules that all name real enforcers', () => {
  let result: Awaited<ReturnType<typeof runGate>>;
  beforeAll(async () => {
    result = await runGate({
      'README.md': '# Rules\n\n## How to add one\n',
      ...topicFiles(
        'real',
        REAL_ENFORCERS.map(([, enforcer]) => topic(rule('do-right', enforcer))),
      ),
    });
  }, GATE_TIMEOUT_MS);

  test('passes, finding every topic file without an index', () => {
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.output).toContain(`${REAL_ENFORCERS.length} rules checked`);
  });

  test('lists the rules only a reviewer enforces', () => {
    const index = REAL_ENFORCERS.findIndex(([name]) => name === 'manual');
    expect(result.output).toContain(`manual: real-${index}/do-right\n`);
  });
});

describe('on a mix of good and broken rules', () => {
  let exitCode: number;
  let lines: string[];
  beforeAll(async () => {
    const result = await runGate({
      ...topicFiles(
        'real',
        REAL_ENFORCERS.map(([, enforcer]) => topic(rule('do-right', enforcer))),
      ),
      ...topicFiles(
        'fake',
        FAKE_ENFORCERS.map(([, enforcer]) => topic(rule('do-right', `\`${enforcer}\``))),
      ),
      ...topicFiles(
        'malformed',
        MALFORMED_RULES.map(([, text]) => topic(text)),
      ),
      'empty.md': topic(),
      'web/nested.md': topic(complete),
    });
    ({ exitCode } = result);
    lines = result.output.split('\n');
  }, GATE_TIMEOUT_MS);

  const problemsIn = (file: string): string[] =>
    lines.filter((line) => line.startsWith(`docs/rules/${file}`));

  test('fails', () => {
    expect(exitCode).toBe(1);
  });

  test.each(REAL_ENFORCERS.map(([name], index) => [name, index] as const))(
    'accepts %s',
    (_name, index) => {
      expect(problemsIn(`real-${index}.md`)).toEqual([]);
    },
  );

  test.each(FAKE_ENFORCERS.map(([name, enforcer], index) => [name, enforcer, index] as const))(
    'rejects %s',
    (_name, enforcer, index) => {
      expect(problemsIn(`fake-${index}.md#do-right: \`${enforcer}\`: `)).toHaveLength(1);
    },
  );

  test.each(MALFORMED_RULES.map(([name, , label], index) => [name, label, index] as const))(
    'rejects a rule with %s',
    (_name, label, index) => {
      expect(problemsIn(`malformed-${index}.md`).join('\n')).toContain(label);
    },
  );

  test.each([
    ['a topic file with no rules', 'empty.md'],
    ['a topic file in a subfolder', 'web/nested.md'],
  ])('rejects %s', (_name, file) => {
    expect(problemsIn(file)).toHaveLength(1);
  });
});

test(
  'fails when there are no topic files at all',
  async () => {
    const { exitCode, output } = await runGate({ 'README.md': '# Rules' });
    expect(exitCode).toBe(1);
    expect(output).toContain('docs/rules: no topic files');
  },
  GATE_TIMEOUT_MS,
);
