import { type Provider, StandardResolutionReasons } from '@openfeature/web-sdk';
import { describe, expect, test } from 'vitest';
import { render } from 'vitest-browser-react';

import {
  createFeatureFlagClient,
  FeatureFlag,
  FeatureFlagProvider,
  parseFeatureFlagsEnv,
  useFeatureFlag,
} from './index';

let nextDomain = 0;
function testDomain(): string {
  nextDomain += 1;
  return `feature-flags-spec-${nextDomain}`;
}

function FlagProbe() {
  const enabled = useFeatureFlag('note-import');
  return (
    <div>
      <span data-testid="hook-state">{enabled ? 'enabled' : 'disabled'}</span>
      <FeatureFlag flag="note-import" fallback={<span>fallback-ui</span>}>
        <span>gated-ui</span>
      </FeatureFlag>
    </div>
  );
}

describe('parseFeatureFlagsEnv', () => {
  test('returns empty overrides for blank input and parses valid boolean overrides', () => {
    expect(parseFeatureFlagsEnv('')).toEqual({});
    expect(parseFeatureFlagsEnv('   ')).toEqual({});
    expect(parseFeatureFlagsEnv('note-import=false')).toEqual({ 'note-import': false });
    expect(parseFeatureFlagsEnv(' note-import = TRUE ')).toEqual({ 'note-import': true });
  });

  test('rejects unknown flag names and invalid values', () => {
    expect(() => parseFeatureFlagsEnv('nonexistent-flag=true')).toThrow(/unknown feature flag/i);
    expect(() => parseFeatureFlagsEnv('note-import=maybe')).toThrow(/invalid boolean value/i);
    expect(() => parseFeatureFlagsEnv('note-import')).toThrow(/expected "flag=true\|false"/i);
    expect(() => parseFeatureFlagsEnv('note-import=true,')).toThrow(/empty entry/i);
  });
});

describe('OpenFeature web client and React integration', () => {
  test('uses defaults from the environment-backed provider and respects overrides', () => {
    const defaultClient = createFeatureFlagClient({ domain: testDomain() });
    expect(defaultClient.isEnabled('note-import')).toBe(true);

    const disabledClient = createFeatureFlagClient({
      domain: testDomain(),
      flags: { 'note-import': false },
    });
    expect(disabledClient.isEnabled('note-import')).toBe(false);
  });

  test('renders FeatureFlag and useFeatureFlag for both enabled and disabled states', async () => {
    const enabledClient = createFeatureFlagClient({
      domain: testDomain(),
      flags: { 'note-import': true },
    });
    const enabledScreen = await render(
      <FeatureFlagProvider client={enabledClient}>
        <FlagProbe />
      </FeatureFlagProvider>,
    );
    await expect.element(enabledScreen.getByTestId('hook-state')).toHaveTextContent('enabled');
    await expect.element(enabledScreen.getByText('gated-ui')).toBeVisible();
    await expect.element(enabledScreen.getByText('fallback-ui')).not.toBeInTheDocument();
    await enabledScreen.unmount();

    const disabledClient = createFeatureFlagClient({
      domain: testDomain(),
      flags: { 'note-import': false },
    });
    const disabledScreen = await render(
      <FeatureFlagProvider client={disabledClient}>
        <FlagProbe />
      </FeatureFlagProvider>,
    );
    await expect.element(disabledScreen.getByTestId('hook-state')).toHaveTextContent('disabled');
    await expect.element(disabledScreen.getByText('fallback-ui')).toBeVisible();
    await expect.element(disabledScreen.getByText('gated-ui')).not.toBeInTheDocument();
  });

  test('allows swapping in a custom vendor-style OpenFeature provider and notifies subscribers', async () => {
    const client = createFeatureFlagClient({
      domain: testDomain(),
      flags: { 'note-import': true },
    });
    const screen = await render(
      <FeatureFlagProvider client={client}>
        <FlagProbe />
      </FeatureFlagProvider>,
    );
    await expect.element(screen.getByText('gated-ui')).toBeVisible();

    const customProvider: Provider = {
      metadata: { name: 'custom-vendor-stub' },
      resolveBooleanEvaluation: (flagKey, defaultValue) => ({
        value: flagKey === 'note-import' ? false : defaultValue,
        reason: StandardResolutionReasons.STATIC,
      }),
      resolveStringEvaluation: (_key, defaultValue) => ({ value: defaultValue }),
      resolveNumberEvaluation: (_key, defaultValue) => ({ value: defaultValue }),
      resolveObjectEvaluation: (_key, defaultValue) => ({ value: defaultValue }),
    };

    client.setProvider(customProvider);
    await expect.element(screen.getByTestId('hook-state')).toHaveTextContent('disabled');
    await expect.element(screen.getByText('fallback-ui')).toBeVisible();
  });
});
