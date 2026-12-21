import type { BrowserContext, ConsoleMessage } from '@playwright/test';

/** What a page's Content Security Policy blocked, one readable line each. */
export type CspViolations = string[];

declare global {
  /** Exists only in a page that `watchCspViolations` watches. */
  var reportCspViolation: (violation: string) => Promise<void>;
}

/**
 * Adds every violation in the context's pages to `violations`. Call the returned function before the
 * context closes: it waits for the violations that are still on their way.
 */
export async function watchCspViolations(
  context: BrowserContext,
  violations: CspViolations,
): Promise<() => Promise<void>> {
  // Sees everything a script does, even a blocked `new Function` that the caller catches.
  await context.exposeBinding('reportCspViolation', (_source, violation: string) => {
    violations.push(violation);
  });
  await context.addInitScript(() => {
    globalThis.addEventListener('securitypolicyviolation', (event) => {
      const { effectiveDirective, blockedURI, documentURI, sourceFile, lineNumber, sample } = event;
      const from = sourceFile ? ` at ${sourceFile}:${lineNumber}` : '';
      void globalThis.reportCspViolation(
        `${effectiveDirective} blocked ${blockedURI} on ${documentURI}${from} ${sample}`.trim(),
      );
    });
  });
  // The event never fires in a worker or in a page without JavaScript. The console has those.
  context.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error' && message.text().includes('Content Security Policy')) {
      violations.push(`console: ${message.text()}`);
    }
  });

  return async () => {
    // The browser answers in order, so its answer comes after the violations it had to report. A
    // page that closed or crashed meanwhile has nothing more to say.
    await Promise.allSettled(context.pages().map((page) => page.evaluate(() => document.title)));
  };
}
