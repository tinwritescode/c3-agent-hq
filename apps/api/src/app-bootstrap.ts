import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module';
import { type AppConfig, isProduction, loadConfig } from './config/config';
import { AgentOrchestrationService } from './modules/agent-hq/domain/agent-orchestration.service';
import { PrismaAgentHqRepository } from './modules/agent-hq/infrastructure/prisma-agent-hq.repository';
import { VercelAiLlmProvider } from './modules/agent-hq/infrastructure/vercel-ai-llm.provider';
import { AttachmentService } from './modules/attachment/domain/attachment.service';
import {
  type ObjectStoragePort,
  UnconfiguredObjectStorage,
} from './modules/attachment/domain/object-storage.port';
import { PrismaAttachmentRepository } from './modules/attachment/infrastructure/prisma-attachment.repository';
import { S3ObjectStorage } from './modules/attachment/infrastructure/s3-object-storage';
import {
  GoEngineNoteExporter,
  GoEngineWakeNotifier,
} from './modules/note/infrastructure/go-engine-note-exporter';
import { PgNoteImportEventSource } from './modules/note/infrastructure/pg-note-import-event-source';
import { PrismaNoteImportRepository } from './modules/note/infrastructure/prisma-note-import.repository';
import { PrismaNoteRepository } from './modules/note/infrastructure/prisma-note.repository';
import { resolveMigrationsDir, runMigrations } from './platform/database/migrator';
import { PrismaService } from './platform/database/prisma.service';
import { bootstrapHttpApp, type HttpSetupHandle } from './platform/httpserver/http-setup';
import { PrismaIdempotencyStore } from './platform/idempotency/prisma-idempotency.store';
import { type AppLogger, createLogger } from './platform/logger/logger';
import { type Observability, startObservability } from './platform/observability/observability';

export type HttpRequestHandler = (req: IncomingMessage, res: ServerResponse) => void;

export interface C3AppContext {
  readonly app: INestApplication;
  readonly cfg: AppConfig;
  readonly log: AppLogger;
  readonly httpHandle: HttpSetupHandle;
  readonly prismaService: PrismaService;
  readonly goEngineConfigured: boolean;
  readonly observability: Observability;
  readonly requestHandler: HttpRequestHandler;
  readonly drainBackgroundWork: () => Promise<void>;
}

function isRequestHandler(value: unknown): value is HttpRequestHandler {
  return typeof value === 'function';
}

/**
 * Shared Composition Root for C3 NestJS (used by both long-running server and
 * serverless entrypoints). Initializes config, Pino logger, Prisma/PostgreSQL
 * pool, optional auto-migrations, feature slices, and HTTP middleware/OpenAPI.
 */
export async function createC3App(): Promise<C3AppContext> {
  const cfg = loadConfig();
  const log = createLogger({ isProd: isProduction(cfg) });
  // First, so the database connection is already inside it.
  const observability = await startObservability({
    dsn: cfg.sentryDsn,
    environment: cfg.appEnv,
    tracesSampleRate: cfg.sentryTracesSampleRate,
  });

  const prismaService = new PrismaService(cfg, log.child({ module: 'database' }));
  await prismaService.connect();

  let noteImportEventSource: PgNoteImportEventSource | undefined;

  try {
    if (cfg.dbAutoMigrate) {
      const migrationsDir = resolveMigrationsDir();
      await runMigrations({
        pool: prismaService.pool,
        migrationsDir,
        log: log.child({ module: 'migrations' }),
      });
    }

    const idempotencyStore = new PrismaIdempotencyStore(prismaService);
    const noteRepository = new PrismaNoteRepository(prismaService);
    const noteImportRepository = new PrismaNoteImportRepository(prismaService);
    const attachmentRepository = new PrismaAttachmentRepository(prismaService);
    const agentHqRepository = new PrismaAgentHqRepository(prismaService);
    const agentLlmProvider = new VercelAiLlmProvider(undefined, {
      allowLoopback: !isProduction(cfg),
    });

    const objectStorage: ObjectStoragePort =
      cfg.s3Bucket !== ''
        ? new S3ObjectStorage({
            endpoint: cfg.s3Endpoint || undefined,
            publicEndpoint: cfg.s3PublicEndpoint || undefined,
            region: cfg.s3Region,
            bucket: cfg.s3Bucket,
            accessKeyId: cfg.s3AccessKey,
            secretAccessKey: cfg.s3SecretKey,
            forcePathStyle: cfg.s3ForcePathStyle,
            log: log.child({ module: 'object-storage' }),
          })
        : new UnconfiguredObjectStorage();

    const goEngineConfigured = cfg.goEngineUrl !== '';
    const goEngineOpts = {
      baseUrl: cfg.goEngineUrl,
      internalSecret: cfg.goEngineInternalSecret,
      timeoutMs: cfg.goEngineTimeoutMs,
      log: log.child({ module: 'go-engine' }),
    };
    const noteExporter = goEngineConfigured ? new GoEngineNoteExporter(goEngineOpts) : undefined;
    const noteImportWakeNotifier = goEngineConfigured
      ? new GoEngineWakeNotifier(goEngineOpts)
      : undefined;
    noteImportEventSource = new PgNoteImportEventSource({
      connectionString: cfg.databaseUrl,
      connectTimeoutMs: cfg.dbConnectTimeoutMs,
      log: log.child({ module: 'note-import-events' }),
    });

    const app = await NestFactory.create(
      AppModule.forRoot({
        cfg,
        log,
        noteRepository,
        noteExporter,
        noteImportRepository,
        noteImportWakeNotifier,
        noteImportEventSource,
        attachmentRepository,
        objectStorage,
        agentHqRepository,
        agentLlmProvider,
        idempotencyStore,
        prismaService,
      }),
      {
        bodyParser: false,
        logger: false,
      },
    );

    const httpHandle = await bootstrapHttpApp({
      app,
      cfg,
      log,
      reportError: observability.reportError,
    });
    await app.init();

    const instance: unknown = app.getHttpAdapter().getInstance();
    if (!isRequestHandler(instance)) {
      throw new Error('expected Express request handler from NestJS HTTP adapter');
    }

    const attachmentService = app.get(AttachmentService);
    const agentOrchestration = app.get(AgentOrchestrationService);

    return {
      app,
      cfg,
      log,
      httpHandle,
      prismaService,
      goEngineConfigured,
      observability,
      requestHandler: instance,
      drainBackgroundWork: async () => {
        await Promise.allSettled([
          attachmentService.drainBackgroundCleanup(),
          agentOrchestration.drainActiveRuns(),
        ]);
      },
    };
  } catch (err) {
    await noteImportEventSource?.stop().catch(() => {});
    await prismaService.disconnect().catch(() => {});
    throw err;
  }
}
