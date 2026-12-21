import 'reflect-metadata';
import { createC3App } from './app-bootstrap';
import { parseListenTarget, resolveListenAddr } from './config/config';
import { assertHttpServer } from './platform/httpserver/http-setup';

/** Part of SHUTDOWN_TIMEOUT: an unreachable Sentry must not hold the shutdown up. */
const FLUSH_TIMEOUT_MS = 2_000;

/**
 * Long-running HTTP entrypoint for the C3 TS API (Docker / local development).
 */
async function main(): Promise<void> {
  const { app, cfg, log, httpHandle, prismaService, goEngineConfigured, observability } =
    await createC3App();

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
      await observability.close(FLUSH_TIMEOUT_MS);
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
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`c3-ts api exited with error: ${message}\n`);
  process.exit(1);
});
