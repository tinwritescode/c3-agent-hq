import type { AuthMode, PublicEnv } from '../env/schema';

export const RUNTIME_CONFIG_STORAGE_KEY = 'c3:runtime-config';

export interface RuntimeConfig {
  readonly publicEnv: PublicEnv;
  readonly authMode: AuthMode;
}

/**
 * Persists the non-secret runtime configuration (`PUBLIC_API_URL`, optional Clerk publishable key,
 * and `authMode`) so the static offline shell can reconstruct matching query keys without SSR.
 */
export function saveRuntimeConfig(config: RuntimeConfig): void {
  if (typeof globalThis.localStorage === 'undefined') {
    return;
  }
  try {
    globalThis.localStorage.setItem(RUNTIME_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Storage may be disabled in private browsing; online usage still works normally.
  }
}
