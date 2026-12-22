import { z } from 'zod';

import { type FeatureFlagOverrides, parseFeatureFlagsEnv } from '../platform/feature-flags/flags';

export const AUTH_PROVIDER_LOCAL = 'local' as const;
export const AUTH_PROVIDER_CLERK = 'clerk' as const;

export type AuthProvider = typeof AUTH_PROVIDER_LOCAL | typeof AUTH_PROVIDER_CLERK;

export const AI_PROVIDER_MOCK = 'mock' as const;
export const AI_PROVIDER_OPENAI_COMPATIBLE = 'openai_compatible' as const;

export type AiProvider = typeof AI_PROVIDER_MOCK | typeof AI_PROVIDER_OPENAI_COMPATIBLE;

/**
 * Local-development fallback encryption key for Agent HQ write-only secrets.
 * Override AGENT_ENCRYPTION_KEY in production deployments with a high-entropy 32+ byte secret.
 */
export const DEFAULT_AGENT_ENCRYPTION_KEY = 'dev-only-agent-encryption-key-change-me-32b';
export const MIN_PRODUCTION_AGENT_ENCRYPTION_KEY_BYTES = 32;
export const DEFAULT_AI_MODEL = 'gpt-4o-mini';

/**
 * Local-development fallback secret.
 * Production startup rejects this value when AUTH_PROVIDER=local so weak defaults never reach prod.
 */
export const DEFAULT_JWT_SECRET = 'dev-only-change-me-in-production-32bytes';

/**
 * Enforces RFC 7518 §3.2 (HS256 requires at least 256 bits / 32 bytes).
 */
export const MIN_PRODUCTION_JWT_SECRET_BYTES = 32;

/**
 * Local-development fallback secret for internal NestJS -> Go engine calls.
 * Production startup rejects this value whenever GO_ENGINE_URL is configured.
 */
export const DEFAULT_GO_ENGINE_INTERNAL_SECRET = 'dev-only-internal-secret-change-me';
export const MIN_PRODUCTION_GO_ENGINE_SECRET_BYTES = 16;

const DURATION_TOKEN_RE = /(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/g;

const DURATION_MULTIPLIERS_MS: Record<string, number> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};

/**
 * Parses Go-style duration strings ("10s", "30m", "1h", "1h30m", "24h", "500ms")
 * or bare millisecond numbers into milliseconds.
 */
export function parseDurationMs(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '0') {
    return 0;
  }
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }

  let totalMs = 0;
  let consumed = 0;
  for (const match of trimmed.matchAll(DURATION_TOKEN_RE)) {
    const [full, numStr, unit] = match;
    if (match.index !== consumed || !numStr || !unit) {
      throw new Error(`invalid duration "${raw}"`);
    }
    const mult = DURATION_MULTIPLIERS_MS[unit];
    if (mult === undefined) {
      throw new Error(`invalid duration unit "${unit}" in "${raw}"`);
    }
    totalMs += Number(numStr) * mult;
    consumed += full.length;
  }
  if (consumed !== trimmed.length || !Number.isFinite(totalMs)) {
    throw new Error(`invalid duration "${raw}"`);
  }
  return Math.round(totalMs);
}

/**
 * Parses byte size strings like "1M", "1MB", "32B", "512K", "2G" (matching Echo BodyLimit).
 */
export function parseByteLimit(raw: string): number {
  const trimmed = raw.trim().toUpperCase();
  if (trimmed === '') {
    return 0;
  }
  const match = /^(\d+(?:\.\d+)?)\s*(B|K|KB|KIB|M|MB|MIB|G|GB|GIB)?$/.exec(trimmed);
  if (!match?.[1]) {
    throw new Error(`invalid byte limit "${raw}"`);
  }
  const value = Number(match[1]);
  const unit = match[2] ?? 'B';
  switch (unit) {
    case 'B':
      return Math.floor(value);
    case 'K':
    case 'KB':
    case 'KIB':
      return Math.floor(value * 1024);
    case 'M':
    case 'MB':
    case 'MIB':
      return Math.floor(value * 1024 * 1024);
    case 'G':
    case 'GB':
    case 'GIB':
      return Math.floor(value * 1024 * 1024 * 1024);
    default:
      throw new Error(`unsupported byte limit unit "${unit}"`);
  }
}

const boolEnv = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === '') return defaultValue;
      const normalized = v.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
      if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
      throw new Error(`invalid boolean value "${v}"`);
    });

const durationEnv = (defaultValue: string) =>
  z
    .string()
    .optional()
    .transform((v) => parseDurationMs(v !== undefined && v.trim() !== '' ? v : defaultValue));

const numberEnv = (defaultValue: number) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === '') return defaultValue;
      const parsed = Number(v.trim());
      if (!Number.isFinite(parsed)) {
        throw new Error(`invalid number value "${v}"`);
      }
      return parsed;
    });

const intEnv = (defaultValue: number) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v.trim() === '') return defaultValue;
      const trimmed = v.trim();
      if (!/^-?\d+$/.test(trimmed)) {
        throw new Error(`invalid integer value "${v}"`);
      }
      const parsed = Number.parseInt(trimmed, 10);
      if (!Number.isSafeInteger(parsed)) {
        throw new Error(`invalid integer value "${v}"`);
      }
      return parsed;
    });

const csvEnv = (defaultValue: string[]) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined) return defaultValue;
      if (v.trim() === '') return [];
      return v.split(',').map((item) => item.trim());
    });

export const rawEnvSchema = z.object({
  APP_ENV: z.string().optional().default('development'),
  SENTRY_DSN: z
    .union([z.literal(''), z.url()])
    .optional()
    .default(''),
  SENTRY_TRACES_SAMPLE_RATE: numberEnv(0.1).refine((rate) => rate >= 0 && rate <= 1, {
    error: 'must be between 0 and 1',
  }),
  ADDR: z.string().optional().default(':8080'),
  PORT: z.string().optional().default(''),
  BODY_LIMIT: z.string().optional().default('1M'),
  CORS_ALLOW_ORIGINS: csvEnv(['*']),
  READ_TIMEOUT: durationEnv('10s'),
  WRITE_TIMEOUT: durationEnv('30s'),
  IDLE_TIMEOUT: durationEnv('60s'),
  REQUEST_TIMEOUT: durationEnv('15s'),
  SHUTDOWN_TIMEOUT: durationEnv('10s'),
  RATE_LIMIT_RPS: numberEnv(20),
  RATE_LIMIT_BURST: intEnv(40),
  AUTH_RATE_LIMIT_RPS: numberEnv(2),
  AUTH_RATE_LIMIT_BURST: intEnv(5),
  TRUST_PROXY_HEADERS: boolEnv(false),
  IDEMPOTENCY_TTL: durationEnv('24h'),

  AUTH_PROVIDER: z.string().optional().default(AUTH_PROVIDER_LOCAL),

  CLERK_SECRET_KEY: z.string().optional().default(''),
  CLERK_JWT_KEY: z.string().optional().default(''),
  CLERK_AUTHORIZED_PARTIES: csvEnv([]),
  CLERK_PROXY_URL: z.string().optional().default(''),

  JWT_SECRET: z.string().optional().default(DEFAULT_JWT_SECRET),
  JWT_ISSUER: z.string().optional().default('c3-api'),
  JWT_TTL: durationEnv('1h'),
  AUTH_DEMO_ENABLED: boolEnv(false),
  AUTH_DEMO_USERNAME: z.string().optional().default('demo'),
  AUTH_DEMO_PASSWORD: z.string().optional().default('demo1234'),

  DATABASE_URL: z
    .string()
    .optional()
    .default('postgres://postgres:postgres@localhost:5432/c3?sslmode=disable'),
  DB_AUTO_MIGRATE: boolEnv(true),
  DB_MAX_CONNS: intEnv(20),
  DB_MIN_CONNS: intEnv(0),
  DB_MAX_CONN_LIFETIME: durationEnv('1h'),
  DB_MAX_CONN_IDLE_TIME: durationEnv('30m'),
  DB_CONNECT_TIMEOUT: durationEnv('10s'),

  GO_ENGINE_URL: z.string().optional().default(''),
  GO_ENGINE_INTERNAL_SECRET: z.string().optional().default(DEFAULT_GO_ENGINE_INTERNAL_SECRET),
  GO_ENGINE_TIMEOUT: durationEnv('30s'),

  S3_ENDPOINT: z.string().optional().default(''),
  S3_PUBLIC_ENDPOINT: z.string().optional().default(''),
  S3_REGION: z.string().optional().default('us-east-1'),
  S3_BUCKET: z.string().optional().default(''),
  S3_ACCESS_KEY: z.string().optional().default(''),
  S3_SECRET_KEY: z.string().optional().default(''),
  S3_FORCE_PATH_STYLE: boolEnv(false),
  ATTACHMENT_PENDING_TTL: durationEnv('24h'),
  ATTACHMENT_CLEANUP_INTERVAL: durationEnv('1h'),

  AI_PROVIDER: z.string().optional().default(AI_PROVIDER_MOCK),
  AI_BASE_URL: z.string().optional().default(''),
  AI_MODEL: z.string().optional().default(DEFAULT_AI_MODEL),
  AI_API_KEY: z.string().optional().default(''),
  AGENT_ENCRYPTION_KEY: z.string().optional().default(DEFAULT_AGENT_ENCRYPTION_KEY),

  FEATURE_FLAGS: z
    .string()
    .optional()
    .default('')
    .transform((raw) => parseFeatureFlagsEnv(raw)),
});

export interface AppConfig {
  readonly appEnv: string;
  /** Empty: errors and traces go nowhere. */
  readonly sentryDsn: string;
  readonly sentryTracesSampleRate: number;
  readonly addr: string;
  readonly port: string;
  readonly bodyLimit: string;
  readonly corsAllowOrigins: readonly string[];
  readonly readTimeoutMs: number;
  readonly writeTimeoutMs: number;
  readonly idleTimeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly shutdownTimeoutMs: number;
  readonly rateLimitRps: number;
  readonly rateLimitBurst: number;
  readonly authRateLimitRps: number;
  readonly authRateLimitBurst: number;
  readonly trustProxyHeaders: boolean;
  readonly idempotencyTtlMs: number;

  readonly authProvider: AuthProvider;

  readonly clerkSecretKey: string;
  readonly clerkJwtKey: string;
  readonly clerkAuthorizedParties: readonly string[];
  readonly clerkProxyUrl: string;

  readonly jwtSecret: string;
  readonly jwtIssuer: string;
  readonly jwtTtlMs: number;
  readonly authDemoEnabled: boolean;
  readonly authDemoUsername: string;
  readonly authDemoPassword: string;

  readonly databaseUrl: string;
  readonly dbAutoMigrate: boolean;
  readonly dbMaxConns: number;
  readonly dbMinConns: number;
  readonly dbMaxConnLifetimeMs: number;
  readonly dbMaxConnIdleTimeMs: number;
  readonly dbConnectTimeoutMs: number;

  readonly goEngineUrl: string;
  readonly goEngineInternalSecret: string;
  readonly goEngineTimeoutMs: number;

  readonly s3Endpoint: string;
  readonly s3PublicEndpoint: string;
  readonly s3Region: string;
  readonly s3Bucket: string;
  readonly s3AccessKey: string;
  readonly s3SecretKey: string;
  readonly s3ForcePathStyle: boolean;
  readonly attachmentPendingTtlMs: number;
  readonly attachmentCleanupIntervalMs: number;

  readonly aiProvider: AiProvider;
  readonly aiBaseUrl: string;
  readonly aiModel: string;
  readonly aiApiKey: string;
  readonly agentEncryptionKey: string;

  readonly featureFlags: FeatureFlagOverrides;
}

export function isProduction(cfg: Pick<AppConfig, 'appEnv'>): boolean {
  return cfg.appEnv === 'production';
}

/**
 * Returns the TCP address to bind. Container and PaaS hosts commonly inject PORT;
 * when ADDR is not explicitly customized, PORT takes precedence.
 */
export function resolveListenAddr(cfg: Pick<AppConfig, 'addr' | 'port'>): string {
  if (cfg.port !== '' && (cfg.addr === '' || cfg.addr === ':8080')) {
    return `:${cfg.port}`;
  }
  if (cfg.addr === '') {
    return ':8080';
  }
  return cfg.addr;
}

export function parseListenTarget(listenAddr: string): { host: string; port: number } {
  const idx = listenAddr.lastIndexOf(':');
  if (idx === -1) {
    throw new Error(`invalid listen address "${listenAddr}"`);
  }
  const hostPart = listenAddr.slice(0, idx).replace(/^\[|\]$/g, '');
  const portPart = Number.parseInt(listenAddr.slice(idx + 1), 10);
  if (!Number.isInteger(portPart) || portPart < 0 || portPart > 65535) {
    throw new Error(`invalid port in listen address "${listenAddr}"`);
  }
  return {
    host: hostPart === '' ? '0.0.0.0' : hostPart,
    port: portPart,
  };
}

/**
 * Parses and validates environment variables into a strongly-typed AppConfig.
 * Enforces Clerk credentials when AUTH_PROVIDER=clerk and strong >= 32-byte
 * JWT_SECRET (RFC 7518 §3.2) in production when AUTH_PROVIDER=local.
 */
export function loadConfig(envSource: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = rawEnvSchema.parse(envSource);
  const authProviderRaw = parsed.AUTH_PROVIDER.trim().toLowerCase();

  let authProvider: AuthProvider;
  if (authProviderRaw === AUTH_PROVIDER_CLERK) {
    authProvider = AUTH_PROVIDER_CLERK;
    if (parsed.CLERK_SECRET_KEY.trim() === '' && parsed.CLERK_JWT_KEY.trim() === '') {
      throw new Error('AUTH_PROVIDER=clerk requires CLERK_SECRET_KEY or CLERK_JWT_KEY');
    }
  } else if (authProviderRaw === AUTH_PROVIDER_LOCAL) {
    authProvider = AUTH_PROVIDER_LOCAL;
    if (parsed.APP_ENV === 'production') {
      const secretBytes = Buffer.byteLength(parsed.JWT_SECRET, 'utf8');
      if (
        parsed.JWT_SECRET === '' ||
        parsed.JWT_SECRET === DEFAULT_JWT_SECRET ||
        secretBytes < MIN_PRODUCTION_JWT_SECRET_BYTES
      ) {
        throw new Error(
          `JWT_SECRET must be set to a strong secret of at least ${MIN_PRODUCTION_JWT_SECRET_BYTES} bytes in production`,
        );
      }
    }
  } else {
    throw new Error(
      `unsupported AUTH_PROVIDER "${authProviderRaw}" (expected "${AUTH_PROVIDER_CLERK}" or "${AUTH_PROVIDER_LOCAL}")`,
    );
  }

  const goEngineUrl = parsed.GO_ENGINE_URL.trim().replace(/\/+$/, '');
  if (goEngineUrl !== '') {
    let parsedGoUrl: URL;
    try {
      parsedGoUrl = new URL(goEngineUrl);
    } catch {
      throw new Error(`GO_ENGINE_URL must be a valid http(s) URL (got "${goEngineUrl}")`);
    }
    if (parsedGoUrl.protocol !== 'http:' && parsedGoUrl.protocol !== 'https:') {
      throw new Error(
        `GO_ENGINE_URL must use http or https protocol (got "${parsedGoUrl.protocol}")`,
      );
    }
    if (parsed.APP_ENV === 'production') {
      const secretBytes = Buffer.byteLength(parsed.GO_ENGINE_INTERNAL_SECRET, 'utf8');
      if (
        parsed.GO_ENGINE_INTERNAL_SECRET === '' ||
        parsed.GO_ENGINE_INTERNAL_SECRET === DEFAULT_GO_ENGINE_INTERNAL_SECRET ||
        secretBytes < MIN_PRODUCTION_GO_ENGINE_SECRET_BYTES
      ) {
        throw new Error(
          `GO_ENGINE_INTERNAL_SECRET must be set to a strong secret of at least ${MIN_PRODUCTION_GO_ENGINE_SECRET_BYTES} bytes in production when GO_ENGINE_URL is configured`,
        );
      }
    }
  }

  const s3Endpoint = parsed.S3_ENDPOINT.trim().replace(/\/+$/, '');
  const s3PublicEndpoint = parsed.S3_PUBLIC_ENDPOINT.trim().replace(/\/+$/, '');
  const s3Region = parsed.S3_REGION.trim() || 'us-east-1';
  const s3Bucket = parsed.S3_BUCKET.trim();
  const s3AccessKey = parsed.S3_ACCESS_KEY.trim();
  const s3SecretKey = parsed.S3_SECRET_KEY.trim();

  for (const [name, value] of [
    ['S3_ENDPOINT', s3Endpoint],
    ['S3_PUBLIC_ENDPOINT', s3PublicEndpoint],
  ] as const) {
    if (value !== '') {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(value);
      } catch {
        throw new Error(`${name} must be a valid http(s) URL (got "${value}")`);
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error(`${name} must use http or https protocol (got "${parsedUrl.protocol}")`);
      }
    }
  }

  const s3Configured =
    s3Endpoint !== '' ||
    s3PublicEndpoint !== '' ||
    s3Bucket !== '' ||
    s3AccessKey !== '' ||
    s3SecretKey !== '';
  if (s3Configured && (s3Bucket === '' || s3AccessKey === '' || s3SecretKey === '')) {
    throw new Error(
      'S3 object storage configuration requires S3_BUCKET, S3_ACCESS_KEY, and S3_SECRET_KEY',
    );
  }

  const aiProviderRaw = parsed.AI_PROVIDER.trim().toLowerCase().replace(/-/g, '_');
  let aiProvider: AiProvider;
  if (aiProviderRaw === AI_PROVIDER_MOCK) {
    aiProvider = AI_PROVIDER_MOCK;
  } else if (aiProviderRaw === AI_PROVIDER_OPENAI_COMPATIBLE) {
    aiProvider = AI_PROVIDER_OPENAI_COMPATIBLE;
  } else {
    throw new Error(
      `unsupported AI_PROVIDER "${aiProviderRaw}" (expected "${AI_PROVIDER_MOCK}" or "${AI_PROVIDER_OPENAI_COMPATIBLE}")`,
    );
  }

  const aiBaseUrl = parsed.AI_BASE_URL.trim().replace(/\/+$/, '');
  if (aiBaseUrl !== '') {
    let parsedAiUrl: URL;
    try {
      parsedAiUrl = new URL(aiBaseUrl);
    } catch {
      throw new Error(`AI_BASE_URL must be a valid http(s) URL (got "${aiBaseUrl}")`);
    }
    if (parsedAiUrl.protocol !== 'http:' && parsedAiUrl.protocol !== 'https:') {
      throw new Error(
        `AI_BASE_URL must use http or https protocol (got "${parsedAiUrl.protocol}")`,
      );
    }
  }

  const aiModel = parsed.AI_MODEL.trim() || DEFAULT_AI_MODEL;
  const aiApiKey = parsed.AI_API_KEY.trim();
  const rawAgentEncryptionKey = parsed.AGENT_ENCRYPTION_KEY.trim();
  if (parsed.APP_ENV === 'production') {
    const keyBytes = Buffer.byteLength(rawAgentEncryptionKey, 'utf8');
    if (
      rawAgentEncryptionKey === '' ||
      rawAgentEncryptionKey === DEFAULT_AGENT_ENCRYPTION_KEY ||
      keyBytes < MIN_PRODUCTION_AGENT_ENCRYPTION_KEY_BYTES
    ) {
      throw new Error(
        `AGENT_ENCRYPTION_KEY must be set to a strong secret of at least ${MIN_PRODUCTION_AGENT_ENCRYPTION_KEY_BYTES} bytes in production`,
      );
    }
  }
  const agentEncryptionKey = rawAgentEncryptionKey || DEFAULT_AGENT_ENCRYPTION_KEY;

  return {
    appEnv: parsed.APP_ENV,
    sentryDsn: parsed.SENTRY_DSN,
    sentryTracesSampleRate: parsed.SENTRY_TRACES_SAMPLE_RATE,
    addr: parsed.ADDR,
    port: parsed.PORT,
    bodyLimit: parsed.BODY_LIMIT,
    corsAllowOrigins: parsed.CORS_ALLOW_ORIGINS,
    readTimeoutMs: parsed.READ_TIMEOUT,
    writeTimeoutMs: parsed.WRITE_TIMEOUT,
    idleTimeoutMs: parsed.IDLE_TIMEOUT,
    requestTimeoutMs: parsed.REQUEST_TIMEOUT,
    shutdownTimeoutMs: parsed.SHUTDOWN_TIMEOUT,
    rateLimitRps: parsed.RATE_LIMIT_RPS,
    rateLimitBurst: parsed.RATE_LIMIT_BURST,
    authRateLimitRps: parsed.AUTH_RATE_LIMIT_RPS,
    authRateLimitBurst: parsed.AUTH_RATE_LIMIT_BURST,
    trustProxyHeaders: parsed.TRUST_PROXY_HEADERS,
    idempotencyTtlMs: parsed.IDEMPOTENCY_TTL,

    authProvider,

    clerkSecretKey: parsed.CLERK_SECRET_KEY,
    clerkJwtKey: parsed.CLERK_JWT_KEY,
    clerkAuthorizedParties: parsed.CLERK_AUTHORIZED_PARTIES,
    clerkProxyUrl: parsed.CLERK_PROXY_URL,

    jwtSecret: parsed.JWT_SECRET,
    jwtIssuer: parsed.JWT_ISSUER,
    jwtTtlMs: parsed.JWT_TTL,
    authDemoEnabled: parsed.AUTH_DEMO_ENABLED,
    authDemoUsername: parsed.AUTH_DEMO_USERNAME,
    authDemoPassword: parsed.AUTH_DEMO_PASSWORD,

    databaseUrl: parsed.DATABASE_URL,
    dbAutoMigrate: parsed.DB_AUTO_MIGRATE,
    dbMaxConns: parsed.DB_MAX_CONNS,
    dbMinConns: parsed.DB_MIN_CONNS,
    dbMaxConnLifetimeMs: parsed.DB_MAX_CONN_LIFETIME,
    dbMaxConnIdleTimeMs: parsed.DB_MAX_CONN_IDLE_TIME,
    dbConnectTimeoutMs: parsed.DB_CONNECT_TIMEOUT,

    goEngineUrl,
    goEngineInternalSecret: parsed.GO_ENGINE_INTERNAL_SECRET,
    goEngineTimeoutMs: parsed.GO_ENGINE_TIMEOUT,

    s3Endpoint,
    s3PublicEndpoint,
    s3Region,
    s3Bucket,
    s3AccessKey,
    s3SecretKey,
    s3ForcePathStyle: parsed.S3_FORCE_PATH_STYLE,
    attachmentPendingTtlMs: parsed.ATTACHMENT_PENDING_TTL,
    attachmentCleanupIntervalMs: parsed.ATTACHMENT_CLEANUP_INTERVAL,

    aiProvider,
    aiBaseUrl,
    aiModel,
    aiApiKey,
    agentEncryptionKey,

    featureFlags: parsed.FEATURE_FLAGS,
  };
}

export const APP_CONFIG_TOKEN = Symbol('APP_CONFIG');
