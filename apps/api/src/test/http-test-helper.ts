import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { z } from 'zod';

import { AppModule, type AppModuleOptions } from '../app.module';
import {
  AI_PROVIDER_MOCK,
  type AppConfig,
  AUTH_PROVIDER_LOCAL,
  DEFAULT_AGENT_ENCRYPTION_KEY,
  DEFAULT_AI_MODEL,
  DEFAULT_GO_ENGINE_INTERNAL_SECRET,
  DEFAULT_JWT_SECRET,
} from '../config/config';
import { InMemoryAgentHqRepository } from '../modules/agent-hq/domain/agent-hq.repository';
import { AgentOrchestrationService } from '../modules/agent-hq/domain/agent-orchestration.service';
import { MemoryNoteRepository } from '../modules/note/domain/note.repository';
import { createOpenFeatureFlags } from '../platform/feature-flags/feature-flags.service';
import { assertHttpServer, bootstrapHttpApp } from '../platform/httpserver/http-setup';
import { MemoryIdempotencyStore } from '../platform/idempotency/idempotency.types';
import { createSilentLogger } from '../platform/logger/logger';
import {
  DISABLED_OBSERVABILITY,
  type Observability,
} from '../platform/observability/observability';

let nextTestFlagDomain = 0;

export function createTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    appEnv: 'development',
    sentryDsn: '',
    sentryTracesSampleRate: 1,
    addr: '127.0.0.1:0',
    port: '',
    bodyLimit: '1M',
    corsAllowOrigins: ['*'],
    readTimeoutMs: 5_000,
    writeTimeoutMs: 5_000,
    idleTimeoutMs: 15_000,
    requestTimeoutMs: 5_000,
    shutdownTimeoutMs: 2_000,
    rateLimitRps: 0,
    rateLimitBurst: 0,
    authRateLimitRps: 0,
    authRateLimitBurst: 0,
    trustProxyHeaders: false,
    idempotencyTtlMs: 60 * 60 * 1000,

    authProvider: AUTH_PROVIDER_LOCAL,

    clerkSecretKey: '',
    clerkJwtKey: '',
    clerkAuthorizedParties: [],
    clerkProxyUrl: '',

    jwtSecret: DEFAULT_JWT_SECRET,
    jwtIssuer: 'c3-test',
    jwtTtlMs: 15 * 60 * 1000,
    authDemoEnabled: true,
    authDemoUsername: 'demo',
    authDemoPassword: 'demo1234',

    databaseUrl: 'postgres://postgres:postgres@localhost:5432/c3?sslmode=disable',
    dbAutoMigrate: false,
    dbMaxConns: 5,
    dbMinConns: 0,
    dbMaxConnLifetimeMs: 5 * 60 * 1000,
    dbMaxConnIdleTimeMs: 60 * 1000,
    dbConnectTimeoutMs: 5_000,

    goEngineUrl: '',
    goEngineInternalSecret: DEFAULT_GO_ENGINE_INTERNAL_SECRET,
    goEngineTimeoutMs: 5_000,

    s3Endpoint: '',
    s3PublicEndpoint: '',
    s3Region: 'us-east-1',
    s3Bucket: '',
    s3AccessKey: '',
    s3SecretKey: '',
    s3ForcePathStyle: false,
    attachmentPendingTtlMs: 24 * 60 * 60 * 1000,
    attachmentCleanupIntervalMs: 0,

    aiProvider: AI_PROVIDER_MOCK,
    aiBaseUrl: '',
    aiModel: DEFAULT_AI_MODEL,
    aiApiKey: '',
    agentEncryptionKey: DEFAULT_AGENT_ENCRYPTION_KEY,

    featureFlags: {},
    ...overrides,
  };
}

/**
 * Extracts the OS-assigned TCP port from a bound Node HTTP server without `as` casts.
 */
export function getBoundPort(server: unknown): number {
  const httpServer = assertHttpServer(server);
  const address = httpServer.address();
  if (!address || typeof address === 'string') {
    throw new Error('expected TCP AddressInfo from bound HTTP server');
  }
  return address.port;
}

/**
 * Parses a Fetch JSON response against a Zod schema (zero `as` casts in tests).
 */
export async function parseJsonResponse<T extends z.ZodType>(
  res: Response,
  schema: T,
): Promise<z.infer<T>> {
  const raw: unknown = await res.json();
  return schema.parse(raw);
}

export interface RunningTestServer {
  readonly app: INestApplication;
  readonly baseUrl: string;
  readonly port: number;
  readonly close: () => Promise<void>;
}

/**
 * Starts a real NestJS HTTP server bound to an OS-assigned ephemeral port (`127.0.0.1:0`)
 * so parallel test suites never collide on hardcoded ports.
 */
export async function startTestServer(
  options: Partial<AppModuleOptions> & { cfg?: AppConfig; observability?: Observability } = {},
): Promise<RunningTestServer> {
  const cfg = options.cfg ?? createTestConfig();
  const log = options.log ?? createSilentLogger();
  nextTestFlagDomain += 1;
  const featureFlags =
    options.featureFlags ??
    createOpenFeatureFlags({
      domain: `c3-api-test-${nextTestFlagDomain}`,
      overrides: cfg.featureFlags,
      ...(options.featureFlagProvider === undefined
        ? {}
        : { provider: options.featureFlagProvider }),
    });

  const app = await NestFactory.create(
    AppModule.forRoot({
      cfg,
      log,
      noteRepository: options.noteRepository ?? new MemoryNoteRepository(),
      noteExporter: options.noteExporter,
      noteImportRepository: options.noteImportRepository,
      noteImportWakeNotifier: options.noteImportWakeNotifier,
      noteImportEventSource: options.noteImportEventSource,
      noteEventBus: options.noteEventBus,
      attachmentRepository: options.attachmentRepository,
      objectStorage: options.objectStorage,
      agentHqRepository: options.agentHqRepository ?? new InMemoryAgentHqRepository(),
      agentLlmProvider: options.agentLlmProvider,
      agentRunEventBus: options.agentRunEventBus,
      secretVault: options.secretVault,
      loopbackMcpServer: options.loopbackMcpServer,
      connectorSsrfOptions: options.connectorSsrfOptions,
      llmSsrfOptions: options.llmSsrfOptions,
      idempotencyStore: options.idempotencyStore ?? new MemoryIdempotencyStore(),
      verifier: options.verifier,
      tokenManager: options.tokenManager,
      demoCredentials: options.demoCredentials,
      mountLocalTokenRoute: options.mountLocalTokenRoute,
      featureFlags,
    }),
    {
      bodyParser: false,
      logger: false,
    },
  );

  const handle = await bootstrapHttpApp({
    app,
    cfg,
    log,
    reportError: (options.observability ?? DISABLED_OBSERVABILITY).reportError,
  });
  const httpServer = assertHttpServer(await app.listen(0, '127.0.0.1'));
  const port = getBoundPort(httpServer);
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    app,
    baseUrl,
    port,
    close: async () => {
      await app.get(AgentOrchestrationService).drainActiveRuns();
      handle.dispose();
      await app.close();
    },
  };
}
