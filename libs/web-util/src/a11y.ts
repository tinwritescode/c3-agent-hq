import axe, { type Result, type RunOptions } from 'axe-core';

/** axe-core tags enforcing WCAG 2.2 Level AA (and the A / 2.0 / 2.1 rules it builds on). */
export const WCAG_22_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] as const;

export interface A11yCheckOptions {
  /** Rule ids to disable only when a test deliberately isolates an unrelated rule. */
  readonly disabledRules?: readonly string[];
}

export interface A11yViolationSummary {
  readonly id: string;
  readonly impact?: string | null | undefined;
  readonly help: string;
  readonly helpUrl: string;
  readonly nodes: readonly {
    readonly html: string;
    readonly target: readonly unknown[];
    readonly failureSummary?: string | undefined;
  }[];
}

/** Formats axe-core violations into a readable error message for test output. */
export function formatA11yViolations(violations: readonly A11yViolationSummary[]): string {
  return violations
    .map((violation) => {
      const impact = violation.impact ?? 'unknown';
      const nodes = violation.nodes
        .map((node) => {
          const selector = node.target.map(String).join(' ');
          const summary = node.failureSummary ? `\n    ${node.failureSummary}` : '';
          return `  - ${selector}\n    ${node.html}${summary}`;
        })
        .join('\n');
      return `[${impact}] ${violation.id}: ${violation.help} (${violation.helpUrl})\n${nodes}`;
    })
    .join('\n\n');
}

/** Runs axe-core against WCAG 2.2 AA on `context` (defaults to `document.body`). */
export async function runA11yCheck(
  context: Element | Document = document.body,
  options: A11yCheckOptions = {},
): Promise<Result[]> {
  const rules: NonNullable<RunOptions['rules']> = {};
  for (const ruleId of options.disabledRules ?? []) {
    rules[ruleId] = { enabled: false };
  }
  const runOptions: RunOptions = {
    runOnly: {
      type: 'tag',
      values: [...WCAG_22_AA_TAGS],
    },
    ...(options.disabledRules === undefined ? {} : { rules }),
  };
  const { violations } = await axe.run(context, runOptions);
  return violations;
}

/** Throws an Error listing every WCAG 2.2 AA violation found inside `context`. */
export async function expectNoA11yViolations(
  context: Element | Document = document.body,
  options: A11yCheckOptions = {},
): Promise<void> {
  const violations = await runA11yCheck(context, options);
  if (violations.length > 0) {
    throw new Error(
      `Found ${String(violations.length)} WCAG 2.2 AA violation(s):\n\n${formatA11yViolations(violations)}`,
    );
  }
}
