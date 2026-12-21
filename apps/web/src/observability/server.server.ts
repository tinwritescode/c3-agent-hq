import type { NodeOptions } from '@sentry/node';

import { publicEnvOnServer } from '../env/env.server';

import { captureContext } from './capture-context';
import { privacyOptions } from './sentry-options';

type Sentry = typeof import('@sentry/node');

/**
 * Starts Sentry in this server process once, or returns undefined without a DSN. Nitro's plugins and
 * the app are separate bundles, so "once" is read from the SDK's own global client.
 */
async function startedSdk(): Promise<Sentry | undefined> {
  const env = publicEnvOnServer();
  if (env.PUBLIC_SENTRY_DSN === '') {
    return undefined;
  }
  const Sentry = await import('@sentry/node');
  if (Sentry.getClient() === undefined) {
    const options: NodeOptions = {
      dsn: env.PUBLIC_SENTRY_DSN,
      environment: env.PUBLIC_SENTRY_ENVIRONMENT,
      ...privacyOptions,
      defaultIntegrations: false,
      integrations: [
        Sentry.eventFiltersIntegration(),
        Sentry.functionToStringIntegration(),
        Sentry.linkedErrorsIntegration(),
        Sentry.dedupeIntegration(),
        Sentry.contextLinesIntegration(),
        // Errors nobody catches arrive through Nitro's own hook; see nitro/observability.ts.
        Sentry.nodeContextIntegration(),
      ],
    };
    Sentry.init(options);
  }
  return Sentry;
}

/** Reports an error from server rendering. Does nothing without a DSN and never rejects. */
export async function reportOnServer(error: unknown): Promise<void> {
  try {
    const sentry = await startedSdk();
    sentry?.captureException(error, captureContext(error));
  } catch {
    // Reporting must never break the page it reports about.
  }
}

/** Waits until everything reported so far is sent, or until the timeout. */
export async function flushServer(timeoutMs: number): Promise<void> {
  const sentry = await startedSdk();
  await sentry?.flush(timeoutMs);
}
