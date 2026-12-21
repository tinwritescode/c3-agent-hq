// The ESLint fallback (ADR 0004): only rules oxlint cannot run. Both need TypeScript's type
// checker, which oxlint does not hand to JS plugins. Every other rule belongs in .oxlintrc.jsonc.
import { join } from 'node:path';

import query from '@tanstack/eslint-plugin-query';
import router from '@tanstack/eslint-plugin-router';
import parser from '@typescript-eslint/parser';
import oxlint from 'eslint-plugin-oxlint';

export default [
  {
    ignores: [
      '**/dist/**',
      '**/.output/**',
      '**/generated/**',
      '**/.astro/**',
      'tools/oxc/test/fixtures/**',
    ],
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser, parserOptions: { projectService: true } },
    plugins: { '@tanstack/query': query, '@tanstack/router': router },
    rules: {
      '@tanstack/query/no-void-query-fn': 'error',
      '@tanstack/router/prefer-structural-sharing': 'error',
    },
  },
  // Last: turns off any rule added above that oxlint already runs.
  ...oxlint.buildFromOxlintConfigFile(join(import.meta.dirname, '.oxlintrc.jsonc')),
];
