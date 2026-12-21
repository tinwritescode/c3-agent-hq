import { z } from 'zod';

const STACK_VARIABLE = 'C3_E2E_STACK';

const databaseEnvSchema = z.object({
  TEST_DATABASE_URL: z.string({
    error: 'Set TEST_DATABASE_URL to a PostgreSQL 16 server whose user may create databases.',
  }),
});

/** What the tests need to know about the running stack. */
const stackSchema = z.object({
  apiUrl: z.url(),
  webUrl: z.url(),
  databaseUrl: z.string(),
  jwtSecret: z.string(),
  /** MinIO, which only the compose stack starts. */
  storageUrl: z.url().optional(),
});

export type StackInfo = z.infer<typeof stackSchema>;

export function isCi(): boolean {
  return Boolean(process.env['CI']);
}

/** The server to create a database on. The run never touches the database this URL names. */
export function databaseServerUrl(): string {
  return databaseEnvSchema.parse(process.env).TEST_DATABASE_URL;
}

export interface ExternalStorageConfig {
  readonly endpoint: string;
  readonly accessKey: string;
  readonly secretKey: string;
  readonly region: string;
}

/** Optional already-running MinIO/S3 endpoint for E2E runs (e.g. CI service). */
export function externalStorageConfig(): ExternalStorageConfig | undefined {
  const endpoint = process.env['TEST_S3_ENDPOINT']?.trim() ?? '';
  if (endpoint === '') {
    return undefined;
  }
  const accessKey = process.env['TEST_S3_ACCESS_KEY']?.trim() ?? '';
  const secretKey = process.env['TEST_S3_SECRET_KEY']?.trim() ?? '';
  const region = process.env['TEST_S3_REGION']?.trim() ?? '';
  return {
    endpoint: endpoint.replace(/\/+$/, ''),
    accessKey: accessKey === '' ? 'c3-local' : accessKey,
    secretKey: secretKey === '' ? 'c3-local-secret' : secretKey,
    region: region === '' ? 'us-east-1' : region,
  };
}

/** What a child process needs from this one. The rest stays behind, so your shell cannot change a run. */
export function childProcessBasics(): Record<string, string> {
  const { PATH = '', HOME = '' } = process.env;
  return { PATH, HOME };
}

/** Whether to test the Docker images of `docker-compose.yml` instead of servers from source. */
export function runsOnCompose(): boolean {
  return process.env['E2E_STACK'] === 'compose';
}

/** What the `docker` command needs to find its server and its login. */
export function dockerEnvironment(): Record<string, string> {
  const found = ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG'].flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value] as const];
  });
  return { ...childProcessBasics(), ...Object.fromEntries(found) };
}

/** Playwright hands the environment of the global setup to its workers. */
export function publishStack(stack: StackInfo): void {
  process.env[STACK_VARIABLE] = JSON.stringify(stack);
}

export function runningStack(): StackInfo {
  const value = process.env[STACK_VARIABLE];
  if (value === undefined) {
    throw new Error('the stack is not running: start the tests with `bunx nx run web-e2e:e2e`');
  }
  return stackSchema.parse(JSON.parse(value));
}
