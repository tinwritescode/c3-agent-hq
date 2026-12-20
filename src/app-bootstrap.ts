import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { type AppConfig, isProduction, loadConfig } from './config/config';
import {
  GoEngineNoteExporter,
  GoEngineWakeNotifier,
} from './modules/note/infrastructure/go-engine-note-exporter';
import { PrismaNoteRepository } from './modules/note/infrastructure/prisma-note.repository';
import { PrismaNoteImportRepository } from './modules/note/infrastructure/prisma-note-import.repository';
import { runMigrations } from './platform/database/migrator';
import { PrismaService } from './platform/database/prisma.service';
import { bootstrapHttpApp, type HttpSetupHandle } from './platform/httpserver/http-setup';
import { PrismaIdempotencyStore } from './platform/idempotency/prisma-idempotency.store';
import { type AppLogger, createLogger } from './platform/logger/logger';

export type HttpRequestHandler = (req: IncomingMessage, res: ServerResponse) => void;

export interface C3AppContext {
  readonly app: INestApplication;
  readonly cfg: AppConfig;
  readonly log: AppLogger;
  readonly httpHandle: HttpSetupHandle;
  readonly prismaService: PrismaService;
  readonly goEngineConfigured: boolean;
  readonly requestHandler: HttpRequestHandler;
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

  const prismaService = new PrismaService(cfg, log.child({ module: 'database' }));
  await prismaService.connect();

  try {
    if (cfg.dbAutoMigrate) {
      const migrationsDir = resolve(process.cwd(), 'prisma', 'migrations');
      await runMigrations({
        pool: prismaService.pool,
        migrationsDir,
        log: log.child({ module: 'migrations' }),
      });
    }

    const idempotencyStore = new PrismaIdempotencyStore(prismaService);
    const noteRepository = new PrismaNoteRepository(prismaService);
    const noteImportRepository = new PrismaNoteImportRepository(prismaService);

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

    const app = await NestFactory.create(
      AppModule.forRoot({
        cfg,
        log,
        noteRepository,
        noteExporter,
        noteImportRepository,
        noteImportWakeNotifier,
        idempotencyStore,
        prismaService,
      }),
      {
        bodyParser: false,
        logger: false,
      },
    );

    const httpHandle = await bootstrapHttpApp({ app, cfg, log });
    await app.init();

    const instance: unknown = app.getHttpAdapter().getInstance();
    if (!isRequestHandler(instance)) {
      throw new Error('expected Express request handler from NestJS HTTP adapter');
    }

    return {
      app,
      cfg,
      log,
      httpHandle,
      prismaService,
      goEngineConfigured,
      requestHandler: instance,
    };
  } catch (err) {
    await prismaService.disconnect().catch(() => {});
    throw err;
  }
}
