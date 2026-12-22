import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

import {
  AUTH_PROVIDER_CLERK,
  AUTH_PROVIDER_LOCAL,
  DEFAULT_AGENT_ENCRYPTION_KEY,
  DEFAULT_GO_ENGINE_INTERNAL_SECRET,
  DEFAULT_JWT_SECRET,
  isProduction,
  loadConfig,
  rawEnvSchema,
  resolveListenAddr,
} from './config';

const readFromRoot = (file: string) =>
  readFileSync(resolve(import.meta.dir, '../../../..', file), 'utf8');

describe('.env.example', () => {
  const example = parseEnv(readFromRoot('.env.example'));

  test('passes the schema', () => {
    expect(() => loadConfig(example)).not.toThrow();
  });

  test('names no variable that neither the API nor docker-compose.yml reads', () => {
    const compose = readFromRoot('docker-compose.yml');
    const unknown = Object.keys(example).filter(
      (name) => !(name in rawEnvSchema.shape) && !compose.includes(`\${${name}:-`),
    );
    expect(unknown).toEqual([]);
  });
});

describe('config', () => {
  test('observability is off by default and refuses a broken setup', () => {
    expect(loadConfig({}).sentryDsn).toBe('');
    expect(loadConfig({ SENTRY_DSN: 'https://key@o1.ingest.sentry.io/2' }).sentryDsn).toBe(
      'https://key@o1.ingest.sentry.io/2',
    );
    expect(() => loadConfig({ SENTRY_DSN: 'not-a-url' })).toThrow();
    expect(() => loadConfig({ SENTRY_TRACES_SAMPLE_RATE: '10' })).toThrow();
  });

  test('loads local provider configuration from env', () => {
    const cfg = loadConfig({
      APP_ENV: 'production',
      AUTH_PROVIDER: 'local',
      ADDR: ':9090',
      CORS_ALLOW_ORIGINS: 'https://a.example.com,https://b.example.com',
      REQUEST_TIMEOUT: '7s',
      JWT_SECRET: 'super-secret-production-signing-key-32b',
      JWT_ISSUER: 'c3-prod',
      JWT_TTL: '30m',
      AGENT_ENCRYPTION_KEY: 'prod-agent-encryption-master-key-32b',
      DATABASE_URL: 'postgres://user:pass@db:5432/app?sslmode=disable',
      DB_AUTO_MIGRATE: 'false',
    });

    expect(isProduction(cfg)).toBe(true);
    expect(cfg.authProvider).toBe(AUTH_PROVIDER_LOCAL);
    expect(cfg.addr).toBe(':9090');
    expect(cfg.corsAllowOrigins).toEqual(['https://a.example.com', 'https://b.example.com']);
    expect(cfg.requestTimeoutMs).toBe(7_000);
    expect(cfg.bodyLimit).toBe('1M');
    expect(cfg.jwtSecret).toBe('super-secret-production-signing-key-32b');
    expect(cfg.jwtIssuer).toBe('c3-prod');
    expect(cfg.jwtTtlMs).toBe(30 * 60 * 1000);
    expect(cfg.databaseUrl).toBe('postgres://user:pass@db:5432/app?sslmode=disable');
    expect(cfg.dbAutoMigrate).toBe(false);
    expect(cfg.dbMaxConns).toBe(20);
  });

  test('loads clerk provider in production without requiring JWT_SECRET', () => {
    const cfg = loadConfig({
      APP_ENV: 'production',
      AUTH_PROVIDER: ' CLERK ',
      CLERK_SECRET_KEY: 'sk_live_example_key',
      CLERK_AUTHORIZED_PARTIES: 'https://app.tinwritescode.xyz,http://localhost:3000',
      AGENT_ENCRYPTION_KEY: 'prod-agent-encryption-master-key-32b',
    });

    expect(cfg.authProvider).toBe(AUTH_PROVIDER_CLERK);
    expect(cfg.clerkSecretKey).toBe('sk_live_example_key');
    expect(cfg.clerkAuthorizedParties).toEqual([
      'https://app.tinwritescode.xyz',
      'http://localhost:3000',
    ]);
  });

  test('rejects clerk provider without keys', () => {
    expect(() =>
      loadConfig({
        AUTH_PROVIDER: 'clerk',
        CLERK_SECRET_KEY: '',
        CLERK_JWT_KEY: '',
      }),
    ).toThrow('CLERK_SECRET_KEY');
  });

  test('rejects unsupported auth provider', () => {
    expect(() =>
      loadConfig({
        AUTH_PROVIDER: 'custom-invalid',
      }),
    ).toThrow('AUTH_PROVIDER');
  });

  test('rejects default JWT_SECRET in production', () => {
    expect(() =>
      loadConfig({
        APP_ENV: 'production',
        AUTH_PROVIDER: 'local',
        JWT_SECRET: DEFAULT_JWT_SECRET,
      }),
    ).toThrow('JWT_SECRET');
  });

  test('rejects short JWT_SECRET in production (< 32 bytes)', () => {
    expect(() =>
      loadConfig({
        APP_ENV: 'production',
        AUTH_PROVIDER: 'local',
        JWT_SECRET: 'too-short-for-hs256',
      }),
    ).toThrow('32 bytes');
  });

  test('honors PaaS PORT when ADDR is default or empty', () => {
    expect(resolveListenAddr({ addr: ':8080', port: '3456' })).toBe(':3456');
    expect(resolveListenAddr({ addr: '127.0.0.1:9000', port: '3456' })).toBe('127.0.0.1:9000');
    expect(resolveListenAddr({ addr: '', port: '' })).toBe(':8080');
  });

  test('validates GO_ENGINE_URL and enforces strong GO_ENGINE_INTERNAL_SECRET in production', () => {
    expect(() =>
      loadConfig({
        GO_ENGINE_URL: 'ftp://internal.local:8081',
      }),
    ).toThrow('http or https');

    expect(() =>
      loadConfig({
        APP_ENV: 'production',
        AUTH_PROVIDER: 'clerk',
        CLERK_SECRET_KEY: 'sk_live_example_key',
        GO_ENGINE_URL: 'http://c3-go-engine.internal:8081',
        GO_ENGINE_INTERNAL_SECRET: DEFAULT_GO_ENGINE_INTERNAL_SECRET,
      }),
    ).toThrow('GO_ENGINE_INTERNAL_SECRET');

    const cfg = loadConfig({
      APP_ENV: 'production',
      AUTH_PROVIDER: 'clerk',
      CLERK_SECRET_KEY: 'sk_live_example_key',
      GO_ENGINE_URL: 'http://c3-go-engine.internal:8081///',
      GO_ENGINE_INTERNAL_SECRET: 'prod-internal-engine-secret-32-bytes',
      GO_ENGINE_TIMEOUT: '45s',
      AGENT_ENCRYPTION_KEY: 'prod-agent-encryption-master-key-32b',
    });
    expect(cfg.goEngineUrl).toBe('http://c3-go-engine.internal:8081');
    expect(cfg.goEngineTimeoutMs).toBe(45_000);
  });

  test('parses FEATURE_FLAGS overrides and rejects unknown or malformed flags', () => {
    const defaultCfg = loadConfig({});
    expect(defaultCfg.featureFlags).toEqual({});

    const overrideCfg = loadConfig({ FEATURE_FLAGS: 'note-import=false' });
    expect(overrideCfg.featureFlags).toEqual({ 'note-import': false });

    expect(() => loadConfig({ FEATURE_FLAGS: 'unknown-flag=true' })).toThrow(
      /unknown feature flag/i,
    );
    expect(() => loadConfig({ FEATURE_FLAGS: 'note-import=nope' })).toThrow(
      /invalid boolean value/i,
    );
  });

  test('validates S3 object storage settings and allows leaving S3 unconfigured', () => {
    const defaultCfg = loadConfig({});
    expect(defaultCfg.s3Endpoint).toBe('');
    expect(defaultCfg.s3PublicEndpoint).toBe('');
    expect(defaultCfg.s3Bucket).toBe('');

    expect(() => loadConfig({ S3_ENDPOINT: 'ftp://minio:9000' })).toThrow('http or https');
    expect(() => loadConfig({ S3_PUBLIC_ENDPOINT: 'not-a-url' })).toThrow('S3_PUBLIC_ENDPOINT');
    expect(() => loadConfig({ S3_ENDPOINT: 'http://localhost:9000' })).toThrow(
      'S3_BUCKET, S3_ACCESS_KEY, and S3_SECRET_KEY',
    );

    const cfg = loadConfig({
      S3_ENDPOINT: 'http://minio:9000///',
      S3_PUBLIC_ENDPOINT: 'http://localhost:9000/',
      S3_REGION: 'us-east-1',
      S3_BUCKET: 'c3-attachments',
      S3_ACCESS_KEY: 'access-key',
      S3_SECRET_KEY: 'secret-key',
      S3_FORCE_PATH_STYLE: 'true',
      ATTACHMENT_PENDING_TTL: '12h',
      ATTACHMENT_CLEANUP_INTERVAL: '30m',
    });
    expect(cfg.s3Endpoint).toBe('http://minio:9000');
    expect(cfg.s3PublicEndpoint).toBe('http://localhost:9000');
    expect(cfg.s3Bucket).toBe('c3-attachments');
    expect(cfg.s3ForcePathStyle).toBe(true);
    expect(cfg.attachmentPendingTtlMs).toBe(12 * 60 * 60 * 1000);
    expect(cfg.attachmentCleanupIntervalMs).toBe(30 * 60 * 1000);
  });

  test('validates Agent HQ AI_PROVIDER and AI_BASE_URL settings', () => {
    const defaultCfg = loadConfig({});
    expect(defaultCfg.aiProvider).toBe('mock');
    expect(defaultCfg.aiBaseUrl).toBe('');
    expect(defaultCfg.aiModel).toBe('gpt-4o-mini');
    expect(defaultCfg.agentEncryptionKey.length).toBeGreaterThan(0);

    expect(() => loadConfig({ AI_PROVIDER: 'unsupported' })).toThrow('AI_PROVIDER');
    expect(() => loadConfig({ AI_BASE_URL: 'ftp://llm.local' })).toThrow('http or https');
    expect(() => loadConfig({ AI_BASE_URL: 'not-a-url' })).toThrow('AI_BASE_URL');

    const liveCfg = loadConfig({
      AI_PROVIDER: 'OPENAI_COMPATIBLE',
      AI_BASE_URL: 'https://api.openai.com/v1///',
      AI_MODEL: 'gpt-4.1-mini',
      AI_API_KEY: 'sk-test-1234',
      AGENT_ENCRYPTION_KEY: 'custom-secret-master-key-32bytes!',
    });
    expect(liveCfg.aiProvider).toBe('openai_compatible');
    expect(liveCfg.aiBaseUrl).toBe('https://api.openai.com/v1');
    expect(liveCfg.aiModel).toBe('gpt-4.1-mini');
    expect(liveCfg.aiApiKey).toBe('sk-test-1234');
    expect(liveCfg.agentEncryptionKey).toBe('custom-secret-master-key-32bytes!');

    const hyphenatedCfg = loadConfig({
      AI_PROVIDER: 'openai-compatible',
    });
    expect(hyphenatedCfg.aiProvider).toBe('openai_compatible');
  });

  test('rejects default or short AGENT_ENCRYPTION_KEY in production', () => {
    expect(() =>
      loadConfig({
        APP_ENV: 'production',
        AUTH_PROVIDER: 'clerk',
        CLERK_SECRET_KEY: 'sk_live_example_key',
      }),
    ).toThrow('AGENT_ENCRYPTION_KEY');

    expect(() =>
      loadConfig({
        APP_ENV: 'production',
        AUTH_PROVIDER: 'clerk',
        CLERK_SECRET_KEY: 'sk_live_example_key',
        AGENT_ENCRYPTION_KEY: DEFAULT_AGENT_ENCRYPTION_KEY,
      }),
    ).toThrow('AGENT_ENCRYPTION_KEY');

    expect(() =>
      loadConfig({
        APP_ENV: 'production',
        AUTH_PROVIDER: 'clerk',
        CLERK_SECRET_KEY: 'sk_live_example_key',
        AGENT_ENCRYPTION_KEY: 'too-short-key',
      }),
    ).toThrow('32 bytes');
  });
});
