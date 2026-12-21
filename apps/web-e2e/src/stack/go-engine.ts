import { resolve } from 'node:path';

import { type Server, startServer } from './process';

const GO_ENGINE_DIR = resolve(import.meta.dirname, '../../../go-engine');
const GO_ENGINE_BINARY = resolve(
  import.meta.dirname,
  '../../../../dist/apps',
  process.platform === 'win32' ? 'go-engine.exe' : 'go-engine',
);

interface GoEngineOptions {
  readonly databaseUrl: string;
  readonly internalSecret: string;
  readonly env?: Record<string, string>;
  readonly name?: string;
}

/** The built Go engine worker & exporter; `web-e2e:e2e` builds it first. `address` is its origin. */
export async function startGoEngine(options: GoEngineOptions): Promise<Server> {
  const { databaseUrl, internalSecret, env = {}, name = 'go-engine' } = options;
  const server = await startServer({
    name,
    command: [GO_ENGINE_BINARY],
    cwd: GO_ENGINE_DIR,
    env: {
      // JSON logs, which `listening` reads.
      APP_ENV: 'production',
      ADDR: '127.0.0.1:0',
      DATABASE_URL: databaseUrl,
      GO_ENGINE_INTERNAL_SECRET: internalSecret,
      WORKER_ENABLED: 'true',
      WORKER_CONCURRENCY: '2',
      WORKER_POLL_INTERVAL: '100ms',
      ...env,
    },
    listening: /"msg":"go-engine listening"[^\n]*"addr":"([^"]+)"/,
  });
  return { address: `http://${server.address}`, stop: server.stop };
}
