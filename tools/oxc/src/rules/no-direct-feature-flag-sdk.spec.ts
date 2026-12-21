import { RuleTester } from '../../test/rule-tester.ts';

import { noDirectFeatureFlagSdk } from './no-direct-feature-flag-sdk.ts';

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } });

tester.run('no-direct-feature-flag-sdk', noDirectFeatureFlagSdk, {
  valid: [
    {
      filename: '/repo/libs/web-data-access/src/feature-flags/client.ts',
      code: "import { OpenFeature } from '@openfeature/web-sdk';",
    },
    {
      filename: '/repo/apps/web/src/flags/feature-flags.ts',
      code: "import { OpenFeature } from '@openfeature/web-sdk';",
    },
    {
      filename: '/repo/apps/api/src/platform/feature-flags/feature-flags.service.ts',
      code: "import { OpenFeature } from '@openfeature/server-sdk';",
    },
    {
      filename: '/repo/libs/web-feature-notes/src/note-list/note-list.tsx',
      code: "import { useFeatureFlag } from '@c3/web-data-access/feature-flags';",
    },
    {
      filename: '/repo/apps/api/src/modules/note/presentation/note.controller.ts',
      code: "import { FEATURE_FLAGS_TOKEN } from '../../../platform/feature-flags/feature-flags.service';",
    },
  ],
  invalid: [
    {
      filename: '/repo/libs/web-feature-notes/src/note-list/note-list.tsx',
      code: "import { OpenFeature } from '@openfeature/web-sdk';",
      errors: [{ messageId: 'openfeature' }],
    },
    {
      filename: '/repo/apps/api/src/modules/note/presentation/note.controller.ts',
      code: "import { OpenFeature } from '@openfeature/server-sdk';",
      errors: [{ messageId: 'openfeature' }],
    },
    {
      filename: '/repo/apps/web/src/routes/notes/index.tsx',
      code: "import * as ld from 'launchdarkly-js-client-sdk';",
      errors: [{ messageId: 'vendor' }],
    },
    {
      filename: '/repo/apps/api/src/modules/note/domain/note.service.ts',
      code: "import { init } from '@launchdarkly/node-server-sdk';",
      errors: [{ messageId: 'vendor' }],
    },
    {
      filename: '/repo/libs/web-feature-import/src/note-import/note-import.tsx',
      code: "const mod = import('@growthbook/growthbook-react');",
      errors: [{ messageId: 'vendor' }],
    },
  ],
});
