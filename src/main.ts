import 'reflect-metadata';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { isProduction, loadConfig, parseListenTarget, resolveListenAddr } from './config/config';
import {
  GoEngineNoteExporter,
  GoEngineWakeNotifier,
} from './modules/note/infrastructure/go-engine-note-exporter';
import { PrismaNoteRepository } from './modules/note/infrastructure/prisma-note.repository';
import { PrismaNoteImportRepository } from './modules/note/infrastructure/prisma-note-import.repository';
import { runMigrations } from './platform/database/migrator';
import { PrismaService } from './platform/database/prisma.service';
import { assertHttpServer, bootstrapHttpApp } from './platform/httpserver/http-setup';
import { PrismaIdempotencyStore } from './platform/idempotency/prisma-idempotency.store';
import { createLogger } from './platform/logger/logger';

/**
 * Composition Root for C3 NestJS (Bun + Prisma).
 *
 * Composition Root Rule (SoC): main() ONLY loads typed config, initializes
 * shared infrastructure (Pino logger, Prisma/PostgreSQL pool + advisory-locked
 * startup auto-migrations, Auth Verifier, NestJS + OpenAPI 3.1 + Scalar),
 * wires concrete feature slices, and manages graceful shutdown.
 * No business logic or SQL queries belong here.
 */
async function main(): Promise<void> {
  const cfg = loadConfig();
  const log = createLogger({ isProd: isProduction(cfg) });

  // 1. Connect to PostgreSQL pool + Prisma 7 client (@prisma/adapter-pg).
  const prismaService = new PrismaService(cfg, log.child({ module: 'database' }));
  await prismaService.connect();

  try {
    // 2. Automatically run SQL migrations on startup (protected by
    //    PostgreSQL session advisory locks for safe multi-replica rollouts).
    if (cfg.dbAutoMigrate) {
      const migrationsDir = resolve(process.cwd(), 'prisma', 'migrations');
      await runMigrations({
        pool: prismaService.pool,
        migrationsDir,
        log: log.child({ module: 'migrations' }),
      });
    }

    // 3. Wire concrete persistence & hybrid Go-engine adapters behind consumer-owned seams.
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

    // 4. Build NestJS application with bodyParser disabled so http-setup owns BodyLimit + rawBody.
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

    const listenAddr = resolveListenAddr(cfg);
    const { host, port } = parseListenTarget(listenAddr);

    const httpServer = assertHttpServer(await app.listen(port, host));

    const boundAddr = httpServer.address();
    const displayAddr =
      typeof boundAddr === 'string'
        ? boundAddr
        : boundAddr
          ? `${boundAddr.address}:${boundAddr.port}`
          : listenAddr;

    log.info(
      {
        addr: displayAddr,
        docs: '/docs',
        openapi: '/openapi.json',
        auth_provider: cfg.authProvider,
        go_engine_enabled: goEngineConfigured,
      },
      'http server listening',
    );

    // 5. Graceful shutdown on SIGINT / SIGTERM with bounded drain timeout.
    let shuttingDown = false;
    const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
      if (shuttingDown) {
        return;
      }
      shuttingDown = true;
      log.info({ signal }, 'http server shutting down');

      const forceExitTimer = setTimeout(() => {
        log.error('graceful shutdown timed out; forcing exit');
        process.exit(1);
      }, cfg.shutdownTimeoutMs);
      forceExitTimer.unref?.();

      try {
        httpHandle.dispose();
        await app.close();
        await prismaService.disconnect();
        clearTimeout(forceExitTimer);
        process.exit(0);
      } catch (err) {
        log.error({ err }, 'error during graceful shutdown');
        clearTimeout(forceExitTimer);
        process.exit(1);
      }
    };

    process.once('SIGINT', () => void shutdown('SIGINT'));
    process.once('SIGTERM', () => void shutdown('SIGTERM'));
  } catch (err) {
    await prismaService.disconnect().catch(() => {});
    throw err;
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`c3-nest exited with error: ${message}\n`);
  process.exit(1);
});
