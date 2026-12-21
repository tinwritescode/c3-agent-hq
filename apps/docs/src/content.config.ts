import { docsSchema } from '@astrojs/starlight/schema';
import { glob } from 'astro/loaders';
import { defineCollection } from 'astro:content';

const PAGES = 'apps/docs/src/content/docs/';
const RULES = 'docs/rules/';

/** `docs/rules/README.md` becomes `rules`, `<PAGES>/guides/clerk-auth.mdx` becomes `guides/clerk-auth`. */
function toPageId(entry: string): string {
  const page = entry.startsWith(RULES)
    ? `rules/${entry.slice(RULES.length).replace(/^README\.md$/, 'index.md')}`
    : entry.slice(PAGES.length);
  return page.replace(/\.mdx?$/, '').replace(/\/index$/, '');
}

export const collections = {
  docs: defineCollection({
    // Starlight's own loader reads one folder. The rules stay in docs/rules, where agents read them.
    loader: glob({
      base: '../..',
      pattern: [`${PAGES}**/[^_]*.{md,mdx}`, `${RULES}*.md`],
      generateId: ({ entry }) => toPageId(entry),
    }),
    schema: docsSchema(),
  }),
};
