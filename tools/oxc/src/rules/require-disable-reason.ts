import { defineRule } from '@oxlint/plugins';

/** Every `oxlint-disable` / `eslint-disable` names its rules and says why, after ` -- `. */
export const requireDisableReason = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Require a rule name and a reason on every lint disable comment.' },
    messages: {
      missingRule: 'Name the rules this comment disables; a blanket disable hides future problems.',
      missingReason: 'Add the reason after the rule name: `oxlint-disable-next-line rule -- why`.',
    },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const { type, node, value, justification } of context.sourceCode.getDisableDirectives()
          .directives) {
          if (type === 'enable') {
            continue;
          }
          if (value === '') {
            context.report({ node, messageId: 'missingRule' });
          } else if (justification === '') {
            context.report({ node, messageId: 'missingReason' });
          }
        }
      },
    };
  },
});
