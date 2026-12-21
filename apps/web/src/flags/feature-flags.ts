import {
  createEnvFeatureFlagProvider,
  createFeatureFlagClient,
  DEFAULT_FEATURE_FLAGS_DOMAIN,
  type FeatureFlagClient,
  type FeatureFlagProviderAdapter,
  parseFeatureFlagsEnv,
} from '@c3/web-data-access/feature-flags';

import type { PublicEnv } from '../env/schema';

/**
 * Selects the OpenFeature provider for the web app.
 * Uses the environment-backed provider by default; swap in a vendor OpenFeature provider here
 * (and register any external origin in `src/security/csp-sources.ts`) without changing routes
 * or feature libraries.
 */
export function createAppFeatureFlagsProvider(
  env: Pick<PublicEnv, 'PUBLIC_FEATURE_FLAGS'>,
): FeatureFlagProviderAdapter {
  return createEnvFeatureFlagProvider(parseFeatureFlagsEnv(env.PUBLIC_FEATURE_FLAGS));
}

/** Creates the web app's OpenFeature client bound to the default web domain. */
export function createAppFeatureFlags(): FeatureFlagClient {
  return createFeatureFlagClient({ domain: DEFAULT_FEATURE_FLAGS_DOMAIN });
}
