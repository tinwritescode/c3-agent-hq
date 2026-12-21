/**
 * Registry of all API feature flags and their safe defaults.
 * Add a flag here before reading it in a controller or service.
 */
export const FEATURE_FLAG_DEFAULTS = {
  /** Enables bulk Note Import Job endpoints (`POST /api/v1/notes/imports`, `GET /api/v1/notes/imports/:id`). */
  'note-import': true,
} as const;

export type FeatureFlagKey = keyof typeof FEATURE_FLAG_DEFAULTS;
export type FeatureFlagOverrides = Readonly<Partial<Record<FeatureFlagKey, boolean>>>;
export type FeatureFlagValues = Readonly<Record<FeatureFlagKey, boolean>>;

const KNOWN_FLAG_KEYS = Object.keys(FEATURE_FLAG_DEFAULTS);

export function isFeatureFlagKey(key: string): key is FeatureFlagKey {
  return Object.hasOwn(FEATURE_FLAG_DEFAULTS, key);
}

/**
 * Parses a comma-separated `flag=true|false` environment value (`FEATURE_FLAGS`) into typed
 * overrides. Rejects malformed entries, unknown flag names, and non-boolean values at startup.
 */
export function parseFeatureFlagsEnv(raw: string): FeatureFlagOverrides {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return {};
  }

  const overrides: Partial<Record<FeatureFlagKey, boolean>> = {};
  for (const rawEntry of trimmed.split(',')) {
    const entry = rawEntry.trim();
    if (entry === '') {
      throw new Error('empty entry in FEATURE_FLAGS; expected comma-separated "flag=true|false"');
    }
    const separator = entry.indexOf('=');
    if (separator === -1) {
      throw new Error(`invalid FEATURE_FLAGS entry "${entry}"; expected "flag=true|false"`);
    }
    const key = entry.slice(0, separator).trim();
    const rawValue = entry
      .slice(separator + 1)
      .trim()
      .toLowerCase();
    if (!isFeatureFlagKey(key)) {
      throw new Error(`unknown feature flag "${key}" (known flags: ${KNOWN_FLAG_KEYS.join(', ')})`);
    }
    if (rawValue !== 'true' && rawValue !== 'false') {
      throw new Error(
        `invalid boolean value "${rawValue}" for feature flag "${key}"; expected "true" or "false"`,
      );
    }
    overrides[key] = rawValue === 'true';
  }

  return overrides;
}

/** Merges overrides onto `FEATURE_FLAG_DEFAULTS` so every flag has an explicit boolean state. */
export function resolveFeatureFlags(overrides: FeatureFlagOverrides = {}): FeatureFlagValues {
  return {
    ...FEATURE_FLAG_DEFAULTS,
    ...overrides,
  };
}
