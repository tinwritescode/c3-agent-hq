import {
  type Client,
  type EvaluationContext,
  type InMemoryFlagConfiguration,
  OpenFeature,
  type Provider,
  TypedInMemoryProvider,
} from '@openfeature/server-sdk';

import {
  FEATURE_FLAG_DEFAULTS,
  type FeatureFlagKey,
  type FeatureFlagOverrides,
  resolveFeatureFlags,
} from './flags';

export type { EvaluationContext, Provider as FeatureFlagProviderAdapter };

export const FEATURE_FLAGS_TOKEN = Symbol('FEATURE_FLAGS');

/** Default OpenFeature domain used by the running API server. */
export const DEFAULT_API_FEATURE_FLAGS_DOMAIN = 'c3-api';

export interface FeatureFlags {
  /** Evaluates a boolean feature flag against the active OpenFeature provider. */
  isEnabled(key: FeatureFlagKey, context?: EvaluationContext): Promise<boolean>;
  /** Swaps the active OpenFeature provider for this service's domain (env or vendor SDK). */
  setProvider(provider: Provider): void;
}

export interface CreateOpenFeatureFlagsOptions {
  /** Environment overrides for the default environment-backed provider. */
  readonly overrides?: FeatureFlagOverrides;
  /** Custom OpenFeature provider (e.g. a vendor SDK). Defaults to the environment-backed provider. */
  readonly provider?: Provider;
  /** OpenFeature domain isolating this service's provider binding. */
  readonly domain?: string;
}

/** Builds an environment-backed OpenFeature `Provider` from flag defaults plus overrides. */
export function createEnvFeatureFlagProvider(overrides?: FeatureFlagOverrides): Provider {
  const resolved = resolveFeatureFlags(overrides);
  const configuration: InMemoryFlagConfiguration = {};
  for (const [key, enabled] of Object.entries(resolved)) {
    configuration[key] = {
      variants: { on: true, off: false },
      defaultVariant: enabled ? 'on' : 'off',
      disabled: false,
    };
  }
  return new TypedInMemoryProvider(configuration);
}

/**
 * Vendor-neutral OpenFeature wrapper for the API.
 * Uses `createEnvFeatureFlagProvider` by default; pass a custom `provider` from `app-bootstrap.ts`
 * to plug in a vendor OpenFeature provider later without changing any controller or service.
 */
export class OpenFeatureFlagsService implements FeatureFlags {
  private readonly domain: string;
  private readonly client: Client;

  constructor(options: CreateOpenFeatureFlagsOptions = {}) {
    this.domain = options.domain ?? DEFAULT_API_FEATURE_FLAGS_DOMAIN;
    const provider = options.provider ?? createEnvFeatureFlagProvider(options.overrides);
    OpenFeature.setProvider(this.domain, provider);
    this.client = OpenFeature.getClient(this.domain);
  }

  isEnabled(key: FeatureFlagKey, context?: EvaluationContext): Promise<boolean> {
    return this.client.getBooleanValue(key, FEATURE_FLAG_DEFAULTS[key], context);
  }

  setProvider(provider: Provider): void {
    OpenFeature.setProvider(this.domain, provider);
  }
}

export function createOpenFeatureFlags(
  options: CreateOpenFeatureFlagsOptions = {},
): OpenFeatureFlagsService {
  return new OpenFeatureFlagsService(options);
}
