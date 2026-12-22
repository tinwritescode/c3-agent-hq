import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

import { type Server, startServer } from './process';

const API_DIR = resolve(import.meta.dirname, '../../../api');

interface ApiOptions {
  readonly databaseUrl: string;
  readonly jwtSecret: string;
  /** Only for a test whose API comes up after the web app; otherwise the system chooses. */
  readonly port?: number;
  /** More of the API's variables, such as a rate limit for a second API. */
  readonly env?: Record<string, string>;
  readonly name?: string;
}

/** The real API, from source. `address` is its origin. */
export async function startApi(options: ApiOptions): Promise<Server> {
  const { databaseUrl, jwtSecret, port = 0, env = {}, name = 'api' } = options;
  const server = await startServer({
    name,
    // Bun reads .env files by itself; your own must not change a test run.
    command: ['bun', '--no-env-file', 'src/main.ts'],
    cwd: API_DIR,
    env: {
      // JSON logs, which `listening` reads.
      APP_ENV: 'production',
      ADDR: `127.0.0.1:${port}`,
      DATABASE_URL: databaseUrl,
      AUTH_PROVIDER: 'local',
      JWT_SECRET: jwtSecret,
      AGENT_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      // All tests share one address. A test about the limits starts its own API.
      RATE_LIMIT_RPS: '500',
      RATE_LIMIT_BURST: '1000',
      ...env,
    },
    listening: /"addr":"([^"]+)"[^\n]*"msg":"http server listening"/,
  });
  return { address: `http://${server.address}`, stop: server.stop };
}
