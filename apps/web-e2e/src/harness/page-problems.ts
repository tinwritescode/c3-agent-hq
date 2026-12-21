import type { Page } from '@playwright/test';

/** Collects what the page reports from now on: exceptions, console errors, failed hydration. */
export function pageProblems(page: Page): readonly string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(message.text());
    }
  });
  return problems;
}
