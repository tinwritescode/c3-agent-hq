import { createContext, type ReactNode, use, useSyncExternalStore } from 'react';

import type { FeatureFlagClient } from './client';
import type { FeatureFlagKey } from './flags';

const FeatureFlagContext = createContext<FeatureFlagClient | undefined>(undefined);

interface FeatureFlagProviderProps {
  readonly client: FeatureFlagClient;
  readonly children: ReactNode;
}

/** Provides the OpenFeature client to routes and feature libraries. */
export function FeatureFlagProvider({ client, children }: FeatureFlagProviderProps) {
  return <FeatureFlagContext value={client}>{children}</FeatureFlagContext>;
}

/** Returns the active OpenFeature client from React context. */
export function useFeatureFlagClient(): FeatureFlagClient {
  const client = use(FeatureFlagContext);
  if (client === undefined) {
    throw new Error('useFeatureFlagClient needs a FeatureFlagProvider above it');
  }
  return client;
}

/**
 * Evaluates a boolean feature flag reactively through OpenFeature.
 * Re-renders automatically when an asynchronous or streaming OpenFeature provider updates.
 */
export function useFeatureFlag(key: FeatureFlagKey): boolean {
  const client = useFeatureFlagClient();
  return useSyncExternalStore(
    (listener) => client.subscribe(listener),
    () => client.isEnabled(key),
    () => client.isEnabled(key),
  );
}

interface FeatureFlagProps {
  readonly flag: FeatureFlagKey;
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
}

/** Declarative gate for composing flagged UI in routes and feature components. */
export function FeatureFlag({ flag, children, fallback = null }: FeatureFlagProps) {
  const enabled = useFeatureFlag(flag);
  return enabled ? children : fallback;
}
