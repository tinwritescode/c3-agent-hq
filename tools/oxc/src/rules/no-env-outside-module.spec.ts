import { RuleTester } from '../../test/rule-tester.ts';

import { noEnvOutsideModule } from './no-env-outside-module.ts';

const ELSEWHERE = '/repo/apps/web/src/auth/access-token.ts';

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } });

tester.run('no-env-outside-module', noEnvOutsideModule, {
  valid: [
    { filename: '/repo/apps/web/src/env/env.server.ts', code: 'parse(process.env);' },
    { filename: '/repo/apps/api/src/config/config.ts', code: 'parse(process.env);' },
    // Specs, scripts and tool configs are not part of an app.
    { filename: '/repo/apps/api/src/note.spec.ts', code: "process.env['TEST_DATABASE_URL'];" },
    { filename: '/repo/apps/api/scripts/seed.ts', code: "process.env['DATABASE_URL'];" },
    { filename: '/repo/apps/docs/astro.config.mjs', code: 'process.env.PUBLIC_SITE_URL;' },
    // Not configuration: Vite replaces it while building the server or the browser bundle.
    { filename: ELSEWHERE, code: 'if (import.meta.env.SSR) {}' },
    { filename: ELSEWHERE, code: "import { publicEnv } from '../env/public-env';" },
    { filename: ELSEWHERE, code: 'process.cwd(); context.env.API_URL;' },
  ],
  invalid: [
    ...[
      'process.env.JWT_SECRET;',
      "process['env'].JWT_SECRET;",
      'Bun.env.JWT_SECRET;',
      'globalThis.process.env.JWT_SECRET;',
      'import.meta.env.VITE_API_URL;',
      'const all = import.meta.env;',
      'const { env } = process;',
      "import { env } from 'node:process';",
      "import { env as environment } from 'process';",
    ].map((code) => ({ filename: ELSEWHERE, code, errors: [{ messageId: 'elsewhere' }] })),
    {
      filename: '/repo/libs/web-data-access/src/api-client/api-client.ts',
      code: 'process.env.API_URL;',
      errors: [{ messageId: 'elsewhere' }],
    },
    {
      filename: '/repo/apps/api/src/modules/note/note.module.ts',
      code: 'process.env.DATABASE_URL;',
      errors: [{ messageId: 'elsewhere' }],
    },
  ],
});
