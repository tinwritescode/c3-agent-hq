import {
  type Client,
  type InMemoryFlagConfiguration,
  OpenFeature,
  type Provider,
  ProviderEvents,
  TypedInMemoryProvider,
} from '@openfeature/web-sdk';

import {
  FEATURE_FLAG_DEFAULTS,
  type FeatureFlagKey,
  type FeatureFlagOverrides,
  resolveFeatureFlags,
} from './flags';

export type { Client as OpenFeatureClient, Provider as FeatureFlagProviderAdapter };

/** Default OpenFeature domain used by the running web application. */
export const DEFAULT_FEATURE_FLAGS_DOMAIN = 'c3-web';

export interface FeatureFlagClient {
  /** Evaluates a boolean feature flag against the active OpenFeature provider. */
  isEnabled(key: FeatureFlagKey): boolean;
  /** Swaps the active OpenFeature provider for this client's domain (env or vendor SDK). */
  setProvider(provider: Provider): void;
  /** Subscribes to OpenFeature provider lifecycle and configuration change events. */
  subscribe(listener: () => void): () => void;
  /** Underlying OpenFeature client for hooks, tracking, or evaluation details. */
  readonly openFeatureClient: Client;
}

export interface CreateFeatureFlagClientOptions {
  /** Environment or test overrides for the default environment-backed provider. */
  readonly flags?: FeatureFlagOverrides;
  /** Custom OpenFeature provider (e.g. a vendor SDK). Defaults to the environment-backed provider. */
  readonly provider?: Provider;
  /** OpenFeature domain isolating this client's provider binding. */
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
 * Creates a typed OpenFeature client backed by `createEnvFeatureFlagProvider` by default.
 * Swap `provider` (or call `setProvider`) to plug in a vendor OpenFeature provider later.
 */
export function createFeatureFlagClient(
  options: CreateFeatureFlagClientOptions = {},
): FeatureFlagClient {
  const domain = options.domain ?? DEFAULT_FEATURE_FLAGS_DOMAIN;
  const provider = options.provider ?? createEnvFeatureFlagProvider(options.flags);
  OpenFeature.setProvider(domain, provider);
  const openFeatureClient = OpenFeature.getClient(domain);
  const listeners = new Set<() => void>();

  return {
    openFeatureClient,
    isEnabled(key) {
      return openFeatureClient.getBooleanValue(key, FEATURE_FLAG_DEFAULTS[key]);
    },
    setProvider(nextProvider) {
      OpenFeature.setProvider(domain, nextProvider);
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      openFeatureClient.addHandler(ProviderEvents.Ready, listener);
      openFeatureClient.addHandler(ProviderEvents.ConfigurationChanged, listener);
      openFeatureClient.addHandler(ProviderEvents.ContextChanged, listener);
      return () => {
        listeners.delete(listener);
        openFeatureClient.removeHandler(ProviderEvents.Ready, listener);
        openFeatureClient.removeHandler(ProviderEvents.ConfigurationChanged, listener);
        openFeatureClient.removeHandler(ProviderEvents.ContextChanged, listener);
      };
    },
  };
}
