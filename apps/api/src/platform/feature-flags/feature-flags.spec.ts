import { describe, expect, test } from 'bun:test';

import { type Provider, StandardResolutionReasons } from '@openfeature/server-sdk';

import { createOpenFeatureFlags } from './feature-flags.service';
import { parseFeatureFlagsEnv } from './flags';

let nextDomain = 0;
function testDomain(): string {
  nextDomain += 1;
  return `api-feature-flags-spec-${nextDomain}`;
}

describe('parseFeatureFlagsEnv', () => {
  test('parses blank input and valid boolean overrides', () => {
    expect(parseFeatureFlagsEnv('')).toEqual({});
    expect(parseFeatureFlagsEnv('   ')).toEqual({});
    expect(parseFeatureFlagsEnv('note-import=false')).toEqual({ 'note-import': false });
    expect(parseFeatureFlagsEnv(' note-import = TRUE ')).toEqual({ 'note-import': true });
  });

  test('rejects unknown flag names and invalid values', () => {
    expect(() => parseFeatureFlagsEnv('unknown-flag=true')).toThrow(/unknown feature flag/i);
    expect(() => parseFeatureFlagsEnv('note-import=maybe')).toThrow(/invalid boolean value/i);
    expect(() => parseFeatureFlagsEnv('note-import')).toThrow(/expected "flag=true\|false"/i);
    expect(() => parseFeatureFlagsEnv('note-import=true,')).toThrow(/empty entry/i);
  });
});

describe('OpenFeatureFlagsService', () => {
  test('uses defaults from the environment-backed provider and respects overrides', async () => {
    const defaultFlags = createOpenFeatureFlags({ domain: testDomain() });
    expect(await defaultFlags.isEnabled('note-import')).toBe(true);

    const disabledFlags = createOpenFeatureFlags({
      domain: testDomain(),
      overrides: { 'note-import': false },
    });
    expect(await disabledFlags.isEnabled('note-import')).toBe(false);
  });

  test('passes evaluation context and allows swapping to a custom OpenFeature provider', async () => {
    const targetedProvider: Provider = {
      metadata: { name: 'custom-vendor-stub' },
      resolveBooleanEvaluation: (flagKey, defaultValue, context) =>
        Promise.resolve({
          value: flagKey === 'note-import' ? context.targetingKey === 'beta-owner' : defaultValue,
          reason: StandardResolutionReasons.TARGETING_MATCH,
        }),
      resolveStringEvaluation: (_key, defaultValue) => Promise.resolve({ value: defaultValue }),
      resolveNumberEvaluation: (_key, defaultValue) => Promise.resolve({ value: defaultValue }),
      resolveObjectEvaluation: (_key, defaultValue) => Promise.resolve({ value: defaultValue }),
    };

    const flags = createOpenFeatureFlags({
      domain: testDomain(),
      overrides: { 'note-import': true },
    });
    expect(await flags.isEnabled('note-import', { targetingKey: 'regular-owner' })).toBe(true);

    flags.setProvider(targetedProvider);
    expect(await flags.isEnabled('note-import', { targetingKey: 'regular-owner' })).toBe(false);
    expect(await flags.isEnabled('note-import', { targetingKey: 'beta-owner' })).toBe(true);
  });
});
