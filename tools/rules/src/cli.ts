import { resolve } from 'node:path';

import { checkRules } from './check-rules';

const { problems, ruleCount, manual } = await checkRules(resolve(process.argv[2] ?? '.'));
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n\nThe format is in docs/rules/README.md.\n`);
  process.exitCode = 1;
} else {
  const manualList = manual.length > 0 ? `; manual: ${manual.join(', ')}` : '';
  process.stdout.write(`${ruleCount} rules checked${manualList}\n`);
}
