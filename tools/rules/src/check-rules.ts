import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { type CheckEnforcer, createEnforcerCheck } from './enforcers';
import { parseRuleFile } from './rule-file';

const RULES_DIR = 'docs/rules';

export interface RulesReport {
  readonly problems: readonly string[];
  readonly ruleCount: number;
  /** Ids of the rules only a reviewer enforces. */
  readonly manual: readonly string[];
}

/** Checks every topic file in `docs/rules` of the repo at `root`. */
export async function checkRules(root: string): Promise<RulesReport> {
  const files = (await readdir(join(root, RULES_DIR), { recursive: true }))
    .filter((file) => file.endsWith('.md') && basename(file) !== 'README.md')
    .toSorted();
  if (files.length === 0) {
    return { problems: [`${RULES_DIR}: no topic files`], ruleCount: 0, manual: [] };
  }
  const checkEnforcer = createEnforcerCheck(root);
  const reports = await Promise.all(files.map((file) => checkFile(root, file, checkEnforcer)));
  return {
    problems: reports.flatMap(({ problems }) => problems),
    ruleCount: reports.reduce((sum, { ruleCount }) => sum + ruleCount, 0),
    manual: reports.flatMap(({ manual }) => manual),
  };
}

async function checkFile(
  root: string,
  file: string,
  checkEnforcer: CheckEnforcer,
): Promise<RulesReport> {
  const path = `${RULES_DIR}/${file}`;
  if (basename(file) !== file) {
    return {
      problems: [`${path}: topic files sit directly in ${RULES_DIR}`],
      ruleCount: 0,
      manual: [],
    };
  }
  const rules = parseRuleFile(await readFile(join(root, path), 'utf8'));
  if (rules.length === 0) {
    return { problems: [`${path}: no rules; add one as "## <id>"`], ruleCount: 0, manual: [] };
  }
  const problems = await Promise.all(
    rules.map(async (rule) => {
      const enforcerProblems = await Promise.all(
        rule.enforcers.map(async (enforcer) => {
          const problem = await checkEnforcer(enforcer);
          return problem === undefined ? [] : [`\`${enforcer}\`: ${problem}`];
        }),
      );
      return [...rule.problems, ...enforcerProblems.flat()].map(
        (problem) => `${path}#${rule.slug}: ${problem}`,
      );
    }),
  );
  return {
    problems: problems.flat(),
    ruleCount: rules.length,
    manual: rules
      .filter(({ enforcers }) => enforcers.includes('manual'))
      .map(({ slug }) => `${basename(file, '.md')}/${slug}`),
  };
}
