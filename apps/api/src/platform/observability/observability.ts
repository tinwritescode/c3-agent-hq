import type { BunOptions, ErrorEvent } from '@sentry/bun';
import { z } from 'zod';

/** Reports an error the API did not expect. Never throws and never waits. */
export type ErrorReporter = (report: {
  readonly error: unknown;
  readonly requestId: string;
}) => void;

export interface Observability {
  readonly reportError: ErrorReporter;
  /** Waits until everything recorded so far is sent, or until the timeout. */
  readonly flush: (timeoutMs: number) => Promise<void>;
  /** Flushes, then stops recording. */
  readonly close: (timeoutMs: number) => Promise<void>;
}

export interface ObservabilityOptions {
  /** Empty: nothing is recorded, and the SDK is not even loaded. */
  readonly dsn: string;
  readonly environment: string;
  readonly tracesSampleRate: number;
  /** Replaces the network, for tests. */
  readonly transport?: NonNullable<BunOptions['transport']>;
}

export const DISABLED_OBSERVABILITY: Observability = {
  reportError: () => {},
  flush: () => Promise.resolve(),
  close: () => Promise.resolve(),
};

/**
 * Names of the errors Prisma, its adapter and `pg` throw. Their messages can quote the arguments of
 * the call or the offending row, which means Note titles and bodies.
 */
const DATABASE_ERROR_NAME = /^(?:Prisma|DriverAdapterError$|DatabaseError$|error$)/;

const REMOVED_MESSAGE =
  'Database error. The message is only in the API log: look up the request id.';

const codedErrorSchema = z.object({ code: z.string() });

/** The Prisma or PostgreSQL code, the part of a database error that holds no Note content. */
function databaseErrorCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) {
    return undefined;
  }
  const coded = DATABASE_ERROR_NAME.test(error.name)
    ? codedErrorSchema.safeParse(error)
    : undefined;
  return coded?.success ? coded.data.code : databaseErrorCode(error.cause);
}

function withoutDatabaseMessages(event: ErrorEvent): ErrorEvent {
  for (const exception of event.exception?.values ?? []) {
    if (DATABASE_ERROR_NAME.test(exception.type ?? '')) {
      exception.value = REMOVED_MESSAGE;
    }
  }
  return event;
}

/**
 * Starts Sentry and makes it the OpenTelemetry provider, so spans made with `@opentelemetry/api`
 * reach it. Call it before the first request; the rest of the API only knows OpenTelemetry and
 * {@link ErrorReporter}.
 */
export async function startObservability(options: ObservabilityOptions): Promise<Observability> {
  if (options.dsn === '') {
    return DISABLED_OBSERVABILITY;
  }

  const Sentry = await import('@sentry/bun');
  Sentry.init({
    dsn: options.dsn,
    environment: options.environment,
    tracesSampleRate: options.tracesSampleRate,
    ...(options.transport ? { transport: options.transport } : {}),
    enableOpenTelemetrySetup: true,
    enableRuntimeChannelInjection: false,
    // Named one by one: the defaults also record headers, console lines and outgoing calls, and
    // open a second span for every request.
    defaultIntegrations: false,
    integrations: [
      Sentry.eventFiltersIntegration(),
      Sentry.functionToStringIntegration(),
      Sentry.linkedErrorsIntegration(),
      Sentry.dedupeIntegration(),
      Sentry.contextLinesIntegration(),
      Sentry.nodeContextIntegration(),
      Sentry.onUncaughtExceptionIntegration(),
      // Without 'strict' the SDK would keep a process alive that Bun ends today.
      Sentry.onUnhandledRejectionIntegration({ mode: 'strict' }),
      // The SDK warns at start about missing 'diagnostics-channel injection': that is Prisma 6 and 8.
      // Prisma 7 looks up a global this integration sets, which also survives bundling.
      Sentry.prismaIntegration(),
    ],
    // Everything left out here would be collected.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      queues: false,
    },
    beforeSend: withoutDatabaseMessages,
  });

  return {
    reportError: ({ error, requestId }) => {
      const code = databaseErrorCode(error);
      Sentry.captureException(error, {
        tags: { request_id: requestId, ...(code === undefined ? {} : { db_error_code: code }) },
        // Every Prisma error has the same stack, so the code is what tells them apart.
        ...(code === undefined ? {} : { fingerprint: ['{{ default }}', code] }),
      });
    },
    flush: async (timeoutMs) => {
      await Sentry.flush(timeoutMs);
    },
    close: async (timeoutMs) => {
      await Sentry.close(timeoutMs);
    },
  };
}
