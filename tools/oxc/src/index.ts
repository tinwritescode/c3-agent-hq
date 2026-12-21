import { definePlugin } from '@oxlint/plugins';

import { localeAtRender } from './rules/locale-at-render.ts';
import { noDirectFeatureFlagSdk } from './rules/no-direct-feature-flag-sdk.ts';
import { noEnvOutsideModule } from './rules/no-env-outside-module.ts';
import { noHandWrittenContract } from './rules/no-hand-written-contract.ts';
import { noHardcodedStrings } from './rules/no-hardcoded-strings.ts';
import { noUnlocalizedLink } from './rules/no-unlocalized-link.ts';
import { requireDisableReason } from './rules/require-disable-reason.ts';
import { routeFilesCompose } from './rules/route-files-compose.ts';
import { sliceLayers } from './rules/slice-layers.ts';

/** Local oxlint rules, configured as `c3/<rule>` in .oxlintrc.jsonc. See tools/oxc/README.md. */
export default definePlugin({
  meta: { name: 'c3' },
  rules: {
    'locale-at-render': localeAtRender,
    'no-direct-feature-flag-sdk': noDirectFeatureFlagSdk,
    'no-env-outside-module': noEnvOutsideModule,
    'no-hand-written-contract': noHandWrittenContract,
    'no-hardcoded-strings': noHardcodedStrings,
    'no-unlocalized-link': noUnlocalizedLink,
    'require-disable-reason': requireDisableReason,
    'route-files-compose': routeFilesCompose,
    'slice-layers': sliceLayers,
  },
});
