import { describe, expect, test } from 'bun:test';
import {
  AUTH_PROVIDER_CLERK,
  AUTH_PROVIDER_LOCAL,
  DEFAULT_GO_ENGINE_INTERNAL_SECRET,
  DEFAULT_JWT_SECRET,
  isProduction,
  loadConfig,
  resolveListenAddr,
} from './config';

describe('config', () => {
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

  test('honors Railway PORT when ADDR is default or empty', () => {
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
        GO_ENGINE_URL: 'http://c3-go-engine.railway.internal:8081',
        GO_ENGINE_INTERNAL_SECRET: DEFAULT_GO_ENGINE_INTERNAL_SECRET,
      }),
    ).toThrow('GO_ENGINE_INTERNAL_SECRET');

    const cfg = loadConfig({
      APP_ENV: 'production',
      AUTH_PROVIDER: 'clerk',
      CLERK_SECRET_KEY: 'sk_live_example_key',
      GO_ENGINE_URL: 'http://c3-go-engine.railway.internal:8081///',
      GO_ENGINE_INTERNAL_SECRET: 'prod-internal-engine-secret-32-bytes',
      GO_ENGINE_TIMEOUT: '45s',
    });
    expect(cfg.goEngineUrl).toBe('http://c3-go-engine.railway.internal:8081');
    expect(cfg.goEngineTimeoutMs).toBe(45_000);
  });
});
