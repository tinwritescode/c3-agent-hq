import { z } from 'zod';

import { type PublicEnv, publicEnvSchema, type ServerEnv, serverEnvSchema } from './schema';

type Environment = Record<string, string | undefined>;

const MIN_JWT_SECRET_LENGTH = 32;

/**
 * True when running in production. If `APP_ENV` is omitted (such as in a bare Docker or Vercel
 * deploy), `NODE_ENV=production` is treated as production so `dev-token` can never slip through.
 */
export function isProductionEnvironment(environment: Environment): boolean {
  const appEnv = environment['APP_ENV']?.trim();
  if (appEnv === 'production') {
    return true;
  }
  if (environment['VERCEL_ENV']?.trim() === 'production') {
    return true;
  }
  return (
    (appEnv === undefined || appEnv === '') && environment['NODE_ENV']?.trim() === 'production'
  );
}

function authModeProblems(environment: Environment, requirePublishableKey: boolean): string[] {
  const mode = environment['AUTH_MODE'];
  const problems: string[] = [];

  if (mode === 'dev-token') {
    if (isProductionEnvironment(environment)) {
      problems.push('✖ dev-token is refused in production; set AUTH_MODE=clerk\n  → at AUTH_MODE');
    }
    if ((environment['JWT_SECRET'] ?? '').length < MIN_JWT_SECRET_LENGTH) {
      problems.push(
        `✖ must be at least ${MIN_JWT_SECRET_LENGTH} characters when AUTH_MODE=dev-token\n  → at JWT_SECRET`,
      );
    }
    return problems;
  }

  if (mode === 'clerk') {
    if ((environment['CLERK_SECRET_KEY'] ?? '') === '') {
      problems.push('✖ required when AUTH_MODE=clerk\n  → at CLERK_SECRET_KEY');
    }
    if (requirePublishableKey && (environment['PUBLIC_CLERK_PUBLISHABLE_KEY'] ?? '') === '') {
      problems.push('✖ required when AUTH_MODE=clerk\n  → at PUBLIC_CLERK_PUBLISHABLE_KEY');
    }
  }

  return problems;
}

/** The variables only the server may see. Read it inside a handler, not while a module loads. */
export function serverEnv(environment: Environment = process.env): ServerEnv {
  return parse(serverEnvSchema, environment, authModeProblems(environment, false));
}

export function publicEnvOnServer(environment: Environment = process.env): PublicEnv {
  return parse(publicEnvSchema, environment, []);
}

/** Throws one error that names every missing or invalid variable, without printing its value. */
export function validateEnv(environment: Environment = process.env): void {
  parse(
    z.object({ ...publicEnvSchema.shape, ...serverEnvSchema.shape }),
    environment,
    authModeProblems(environment, true),
  );
}

function parse<Schema extends z.ZodType>(
  schema: Schema,
  environment: Environment,
  extraProblems: readonly string[],
): z.infer<Schema> {
  const result = schema.safeParse(environment);
  if (result.success && extraProblems.length === 0) {
    return result.data;
  }
  const parts = [...(result.success ? [] : [z.prettifyError(result.error)]), ...extraProblems];
  throw new Error(`Invalid environment. See apps/web/.env.example.\n${parts.join('\n')}`);
}
