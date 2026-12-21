import { RuleTester } from '../../test/rule-tester.ts';

import { requireDisableReason } from './require-disable-reason.ts';

new RuleTester().run('require-disable-reason', requireDisableReason, {
  valid: [
    'const a = 1;',
    '// a comment that mentions oxlint-disable in passing',
    '// oxlint-disable-next-line no-debugger -- the debugger statement is the fixture\ndebugger;',
    '/* eslint-disable no-console -- a CLI prints to stdout */',
    '// oxlint-enable no-debugger',
  ],
  invalid: [
    {
      code: '// oxlint-disable-next-line no-debugger\ndebugger;',
      errors: [{ messageId: 'missingReason' }],
    },
    {
      code: 'debugger; // eslint-disable-line no-debugger --  ',
      errors: [{ messageId: 'missingReason' }],
    },
    {
      code: '// oxlint-disable-next-line -- no rule is named\ndebugger;',
      errors: [{ messageId: 'missingRule' }],
    },
    {
      code: '/* eslint-disable */\ndebugger;',
      errors: [{ messageId: 'missingRule' }],
    },
  ],
});
