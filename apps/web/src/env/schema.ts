import { parseFeatureFlagsEnv } from '@c3/web-data-access/feature-flags';
import { z } from 'zod';

import { clerkFrontendApi } from '../auth/clerk/publishable-key';

export const authModeSchema = z.enum(['clerk', 'dev-token']);
export type AuthMode = z.infer<typeof authModeSchema>;

/** A server's address, without a slash at the end. */
const origin = z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, ''));

/** What the browser may see. The server sends it with every page, so never put a secret here. */
export const publicEnvSchema = z.object({
  /** The API's origin. Server and browser use the same one, because it is part of the query keys. */
  PUBLIC_API_URL: origin,
  /** Origin of S3-compatible object storage for Attachments. Empty: browser cannot upload or load objects. */
  PUBLIC_STORAGE_URL: z.union([z.literal(''), origin]).default(''),
  /** Not a secret: it can only send events. Empty: nothing is sent, and the SDK is not loaded. */
  PUBLIC_SENTRY_DSN: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).default(''),
  /** The name Sentry shows this deployment under. */
  PUBLIC_SENTRY_ENVIRONMENT: z.string().min(1).default('development'),
  /** Share of page loads, from 0 to 1, whose trace and Web Vitals are sent. Errors always are. */
  PUBLIC_SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.1),
  /** Clerk's publishable key (`pk_test_...` or `pk_live_...`). Required when `AUTH_MODE=clerk`. */
  PUBLIC_CLERK_PUBLISHABLE_KEY: z
    .string()
    .refine((key) => key === '' || clerkFrontendApi(key) !== undefined, 'not a publishable key')
    .default(''),
  /** Comma-separated `flag=true|false` overrides for the environment-backed OpenFeature provider. */
  PUBLIC_FEATURE_FLAGS: z
    .string()
    .default('')
    .superRefine((raw, ctx) => {
      try {
        parseFeatureFlagsEnv(raw);
      } catch (error) {
        ctx.addIssue({
          code: 'custom',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }),
});

/** What only the server may see. */
export const serverEnvSchema = z.object({
  /** Where the server finds the API when that is not `PUBLIC_API_URL`, as inside Docker. */
  API_INTERNAL_URL: z
    .literal('')
    .transform(() => undefined)
    .or(origin)
    .optional(),
  /** Deployment environment; `dev-token` is refused in production. */
  APP_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Required, so nobody deploys an app that signs its own tokens by leaving it out. */
  AUTH_MODE: authModeSchema,
  /** Clerk's secret key (`sk_test_...` or `sk_live_...`). Required when `AUTH_MODE=clerk`. */
  CLERK_SECRET_KEY: z
    .string()
    .refine((key) => key === '' || /^sk_(?:test|live)_.+$/.test(key), 'not a Clerk secret key')
    .default(''),
  /** Shared HS256 secret with the API when `AUTH_MODE=dev-token`. */
  JWT_SECRET: z.string().default(''),
  JWT_ISSUER: z.string().min(1).default('c3-api'),
  DEV_OWNER_ID: z.string().min(1).default('dev-owner'),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;
export type ServerEnv = z.infer<typeof serverEnvSchema>;
