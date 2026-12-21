import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import starlightThemeVintage from 'starlight-theme-vintage';

/**
 * Reads a base URL without its trailing slashes. A blank variable counts as unset.
 * @param {string | undefined} value
 * @param {string} fallback
 */
function readBaseUrl(value, fallback) {
  const url = value === undefined || value === '' ? fallback : value;
  return url.replace(/\/+$/, '');
}

const siteUrl = readBaseUrl(process.env.PUBLIC_SITE_URL, 'https://c3.tinwritescode.xyz');
const apiBaseUrl = readBaseUrl(process.env.PUBLIC_API_URL, 'http://localhost:8080');
const apiDocsUrl = `${apiBaseUrl}/docs`;

/** The repo's rule files, relative to this project. src/content.config.ts loads them. */
const RULES_DIR = '../../docs/rules';

export default defineConfig({
  site: siteUrl,
  prefetch: {
    prefetchAll: true,
    defaultStrategy: 'viewport',
  },
  integrations: [
    starlight({
      title: 'C3 TS Docs',
      description:
        'Interactive learning guide for C3 TS — Nx monorepo with a NestJS (Bun + Prisma 7) API, TanStack Start web app, Go engine, OpenAPI 3.1 (RapiDoc), Clerk & JWT auth, PostgreSQL, and safe auto-migrations.',
      plugins: [starlightThemeVintage()],
      head: [
        {
          tag: 'script',
          attrs: { type: 'speculationrules' },
          content: JSON.stringify({
            prerender: [
              {
                where: {
                  and: [{ href_matches: '/*' }, { not: { href_matches: '/404*' } }],
                },
                eagerness: 'moderate',
              },
            ],
          }),
        },
      ],
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/tinwritescode/c3-ts',
        },
      ],
      customCss: ['./src/styles/custom.css'],
      // Outside src/content/docs, so Starlight must be told to style its headings and asides.
      markdown: { processedDirs: [RULES_DIR] },
      tableOfContents: {
        minHeadingLevel: 2,
        maxHeadingLevel: 3,
      },
      sidebar: [
        {
          label: 'Getting Started',
          items: [
            { label: 'Overview', slug: 'index' },
            { label: 'Quick Start', slug: 'getting-started/quickstart' },
            { label: 'Architecture & SoC', slug: 'getting-started/architecture' },
          ],
        },
        {
          label: 'Learning Phases',
          items: [
            {
              label: 'Phase 1: Layout, Config & Logging',
              slug: 'phases/phase-1-layout-config-logging',
            },
            {
              label: 'Phase 2: NestJS, Middleware & Shutdown',
              slug: 'phases/phase-2-nestjs-middleware-shutdown',
            },
            {
              label: 'Phase 3: OpenAPI 3.1, Scalar & JWT Auth',
              slug: 'phases/phase-3-openapi-scalar-jwt',
            },
            {
              label: 'Phase 4: Vertical Slices & Type-Safe Prisma',
              slug: 'phases/phase-4-vertical-slices-prisma',
            },
            {
              label: 'Phase 5: Postgres & Safe Auto-Migrations',
              slug: 'phases/phase-5-postgres-safe-migrations',
            },
            {
              label: 'Phase 6: Testing, Linting & CI',
              slug: 'phases/phase-6-testing-linting-ci',
            },
          ],
        },
        // Lists every page in the folder; a page sets its place with `sidebar.order`.
        { label: 'Web App', items: [{ autogenerate: { directory: 'web' } }] },
        // Lists every file in docs/rules, so a new topic appears by itself. Starlight matches the
        // directory against file paths, not page URLs.
        { label: 'Rules', items: [{ autogenerate: { directory: RULES_DIR } }] },
        {
          label: 'Engineering Guides',
          items: [
            { label: 'Managed Auth with Clerk', slug: 'guides/clerk-auth' },
            { label: 'Hybrid NestJS + Go Engine', slug: 'guides/hybrid-go-engine' },
            { label: 'Adding a New API / Service', slug: 'guides/adding-a-new-service' },
            { label: 'API Reliability & Edge Cases', slug: 'guides/api-reliability-patterns' },
            { label: 'API Response & Pagination', slug: 'guides/api-response-standards' },
            { label: 'Best Practices & IDE Setup', slug: 'guides/best-practices' },
            { label: 'Safe Schema Migrations', slug: 'guides/safe-migrations' },
            {
              label: 'API Reference (RapiDoc)',
              link: apiDocsUrl,
              attrs: { target: '_blank', rel: 'noopener noreferrer' },
            },
          ],
        },
      ],
    }),
  ],
});
