import {
  breadcrumbsIntegration,
  browserApiErrorsIntegration,
  type BrowserOptions,
  captureException,
  dedupeIntegration,
  eventFiltersIntegration,
  functionToStringIntegration,
  globalHandlersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
  tanstackRouterBrowserTracingIntegration,
} from '@sentry/react';
import type { AnyRouter } from '@tanstack/react-router';

import type { PublicEnv } from '../env/schema';

import { captureContext } from './capture-context';
import { privacyOptions, withoutElementLabels } from './sentry-options';

export interface BrowserSdkOptions {
  readonly env: PublicEnv;
  readonly router: AnyRouter;
  /** Replaces the network, for tests. */
  readonly transport?: NonNullable<BrowserOptions['transport']>;
}

/**
 * Starts Sentry in this tab. Only `browser.ts` may import this file, and only lazily: the SDK is
 * larger than the rest of the app's own code.
 */
export function startSdk({ env, router, transport }: BrowserSdkOptions): (error: unknown) => void {
  init({
    dsn: env.PUBLIC_SENTRY_DSN,
    environment: env.PUBLIC_SENTRY_ENVIRONMENT,
    tracesSampleRate: env.PUBLIC_SENTRY_TRACES_SAMPLE_RATE,
    ...(transport === undefined ? {} : { transport }),
    ...privacyOptions,
    beforeSendSpan: withoutElementLabels,
    // The API's CORS header list allows these headers; nobody else gets them.
    tracePropagationTargets: [env.PUBLIC_API_URL],
    defaultIntegrations: false,
    integrations: [
      eventFiltersIntegration(),
      functionToStringIntegration(),
      browserApiErrorsIntegration(),
      globalHandlersIntegration(),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
      // Clicks would be named by their element's label. Console lines, which can hold anything, are
      // an integration of their own that is left out.
      breadcrumbsIntegration({ dom: false }),
      // Also measures Web Vitals: LCP, CLS and INP. An image's address can hold its file name.
      tanstackRouterBrowserTracingIntegration(router, {
        traceXHR: false,
        ignoreResourceSpans: ['resource.img'],
      }),
    ],
  });
  return (error) => {
    captureException(error, captureContext(error));
  };
}
