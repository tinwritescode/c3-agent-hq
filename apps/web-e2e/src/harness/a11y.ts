import { AxeBuilder } from '@axe-core/playwright';
import { formatA11yViolations, WCAG_22_AA_TAGS } from '@c3/web-util/a11y';
import type { Page } from '@playwright/test';

export interface PageA11yOptions {
  /** Rule ids to disable only when a test deliberately isolates an unrelated rule. */
  readonly disableRules?: readonly string[];
}

/** Runs axe-core against WCAG 2.2 AA on `page` and throws a detailed error on any violation. */
export async function expectNoA11yViolations(
  page: Page,
  options: PageA11yOptions = {},
): Promise<void> {
  let builder = new AxeBuilder({ page }).withTags([...WCAG_22_AA_TAGS]);
  if (options.disableRules !== undefined && options.disableRules.length > 0) {
    builder = builder.disableRules([...options.disableRules]);
  }
  const { violations } = await builder.analyze();
  if (violations.length > 0) {
    throw new Error(
      `Found ${String(violations.length)} WCAG 2.2 AA violation(s) on ${page.url()}:\n\n${formatA11yViolations(violations)}`,
    );
  }
}
