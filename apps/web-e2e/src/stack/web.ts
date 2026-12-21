import { resolve } from 'node:path';

import { type Server, startServer } from './process';

const WEB_DIR = resolve(import.meta.dirname, '../../../web');

/** What to run for each way the app is built. */
const COMMANDS = {
  node: ['node', '.output/server/index.mjs'],
  vercel: ['node', resolve(import.meta.dirname, 'vercel-server.ts')],
} as const;

interface WebOptions {
  readonly apiUrl: string;
  readonly jwtSecret: string;
  readonly env?: Record<string, string>;
  readonly name?: string;
  readonly build?: keyof typeof COMMANDS;
}

/** The built web app; `web-e2e:e2e` builds it first. `address` is its origin. */
export function startWeb(options: WebOptions): Promise<Server> {
  const { apiUrl, jwtSecret, env = {}, name = 'web', build = 'node' } = options;
  return startServer({
    name,
    command: COMMANDS[build],
    cwd: WEB_DIR,
    env: {
      NODE_ENV: 'production',
      APP_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '0',
      PUBLIC_API_URL: apiUrl,
      AUTH_MODE: 'dev-token',
      JWT_SECRET: jwtSecret,
      ...env,
    },
    listening: /Listening on:\s+(http:\/\/[^\s/]+)/,
  });
}
