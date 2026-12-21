import type { BrowserSdkOptions } from './browser-sdk';

type Report = (error: unknown) => void;

/** Longest wait for the browser to be idle. */
const IDLE_TIMEOUT_MS = 5000;

let report: Report = () => {};

/** Reports an error from this tab. Does nothing without a DSN. */
export function reportInBrowser(error: unknown): void {
  report(error);
}

function onError({ error }: ErrorEvent): void {
  // Without an `error` it comes from another origin's script, about which nothing is known.
  if (error !== null && error !== undefined) {
    reportInBrowser(error);
  }
}

function onRejection({ reason }: PromiseRejectionEvent): void {
  reportInBrowser(reason);
}

/**
 * Call it once per tab. The SDK loads after the page is ready, or with the first error, so it costs
 * the first load nothing; until then errors wait in memory.
 */
export function observeBrowser(options: BrowserSdkOptions): void {
  if (options.env.PUBLIC_SENTRY_DSN === '') {
    return;
  }

  const waiting: unknown[] = [];
  let loading = false;

  async function load(): Promise<void> {
    if (loading) {
      return;
    }
    loading = true;
    const { startSdk } = await import('./browser-sdk');
    // From here on the SDK has its own listeners.
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    report = startSdk(options);
    waiting.forEach(report);
  }
  // An ad blocker can refuse the chunk, and the app works the same without it.
  const loadQuietly = (): void => {
    load().catch(() => {});
  };

  report = (error) => {
    waiting.push(error);
    loadQuietly();
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  afterPageLoad(loadQuietly);
}

function afterPageLoad(run: () => void): void {
  const whenIdle = (): void => {
    // Safari has no requestIdleCallback.
    if (typeof requestIdleCallback === 'undefined') {
      setTimeout(run, 1000);
    } else {
      requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    }
  };
  if (document.readyState === 'complete') {
    whenIdle();
  } else {
    window.addEventListener('load', whenIdle, { once: true });
  }
}
