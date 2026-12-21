import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { dockerEnvironment } from '../env/env';

import type { Stack } from '.';
import { freePort } from './free-port';
import { LOG_DIR } from './process';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
/** Enough for a container that starts slowly, not for a build. */
const HEALTHY_TIMEOUT_SECONDS = 120;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const run = promisify(execFile);

/**
 * The stack of `docker-compose.yml`, built from this checkout. It has a project name, ports, volumes
 * and images of its own, so it never meets the one you work with.
 */
export async function startComposeStack(): Promise<Stack> {
  const project = `c3-e2e-${randomBytes(4).toString('hex')}`;
  const jwtSecret = randomBytes(32).toString('hex');
  const [web, api, postgres, engine, minio, minioConsole] = await Promise.all([
    freePort(),
    freePort(),
    freePort(),
    freePort(),
    freePort(),
    freePort(),
  ]);
  const env = {
    ...dockerEnvironment(),
    WEB_PORT: String(web),
    API_PORT: String(api),
    POSTGRES_PORT: String(postgres),
    GO_ENGINE_PORT: String(engine),
    MINIO_PORT: String(minio),
    MINIO_CONSOLE_PORT: String(minioConsole),
    JWT_SECRET: jwtSecret,
    // All tests share one address.
    RATE_LIMIT_RPS: '500',
    RATE_LIMIT_BURST: '1000',
  };
  const compose = (...args: string[]) =>
    run(
      'docker',
      // Your own .env must not change a test run.
      ['compose', '--env-file', '/dev/null', '-p', project, '--profile', 'stack', ...args],
      { cwd: REPO_ROOT, env, maxBuffer: MAX_OUTPUT_BYTES },
    );

  const stop = async () => {
    const { stdout } = await compose('logs', '--no-color', '--timestamps');
    await mkdir(LOG_DIR, { recursive: true });
    await writeFile(join(LOG_DIR, 'compose.log'), stdout);
    await compose('down', '--volumes', '--rmi', 'local', '--timeout', '5');
  };

  try {
    await compose('build', '--quiet');
    await compose('up', '--detach', '--wait', '--wait-timeout', String(HEALTHY_TIMEOUT_SECONDS));
    return {
      info: {
        apiUrl: `http://localhost:${api}`,
        webUrl: `http://localhost:${web}`,
        databaseUrl: `postgres://postgres:postgres@127.0.0.1:${postgres}/c3`,
        jwtSecret,
        storageUrl: `http://localhost:${minio}`,
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
