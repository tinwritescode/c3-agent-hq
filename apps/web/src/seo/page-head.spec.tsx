import { createTestClients, test } from '@c3/web-data-access/testing';
import { setTestLocale } from '@c3/web-i18n/testing';
import { expect } from 'vitest';
import { z } from 'zod';

import { createAppRouter } from '../app-router';
import { createTestAuthSession } from '../testing/render-app';

import { notePreview } from './page-head';

const metaTagSchema = z.object({
  title: z.string().optional(),
  name: z.string().optional(),
  property: z.string().optional(),
  content: z.string().optional(),
});

const headResultSchema = z.object({
  meta: z.array(metaTagSchema.optional()).optional(),
});

const headFnSchema = z.function({ input: [z.unknown()], output: z.unknown() });
type HeadFn = z.infer<typeof headFnSchema>;

const routeNodeSchema = z.object({
  id: z.string().optional(),
  children: z.unknown().optional(),
  parentRoute: z.unknown().optional(),
  options: z
    .object({
      component: z.unknown().optional(),
      head: headFnSchema.optional(),
    })
    .optional(),
});

function hasChildRoutes(children: unknown): boolean {
  if (Array.isArray(children)) {
    return children.length > 0;
  }
  return typeof children === 'object' && children !== null && Object.keys(children).length > 0;
}

/** Walks up from a leaf route to its nearest non-root route defining `head()`. */
function findHeadForLeaf(route: unknown): HeadFn | undefined {
  let current: unknown = route;
  while (current !== undefined && current !== null) {
    const parsed = routeNodeSchema.safeParse(current).data;
    if (!parsed || parsed.id === '__root__') {
      return undefined;
    }
    if (parsed.options?.head !== undefined) {
      return parsed.options.head;
    }
    current = parsed.parentRoute;
  }
  return undefined;
}

test('every page route sets a title and preview metadata', () => {
  setTestLocale('en');
  const { routesByPath } = createAppRouter({
    ...createTestClients(),
    auth: createTestAuthSession(),
  });
  const entries: ReadonlyArray<readonly [string, unknown]> = Object.entries(routesByPath);
  const leafPages = entries.filter(([, route]) => {
    const parsed = routeNodeSchema.safeParse(route).data;
    return parsed?.options?.component !== undefined && !hasChildRoutes(parsed.children);
  });

  expect(leafPages.length).toBeGreaterThan(0);

  for (const [path, route] of leafPages) {
    const head = findHeadForLeaf(route);
    expect(head, `${path} must define head()`).toBeTypeOf('function');
    const parsed = headResultSchema.parse(
      head?.({
        loaderData: undefined,
        match: { search: {} },
      }),
    );
    const meta = (parsed.meta ?? []).filter((tag) => tag !== undefined);

    expect(
      meta.some((tag) => typeof tag.title === 'string' && tag.title.length > 0),
      `${path} must set a page title`,
    ).toBe(true);
    expect(
      meta.some((tag) => tag.name === 'description' && Boolean(tag.content)),
      `${path} must set a meta description`,
    ).toBe(true);
    expect(
      meta.some((tag) => tag.property === 'og:title' && Boolean(tag.content)),
      `${path} must set og:title`,
    ).toBe(true);
    expect(
      meta.some((tag) => tag.property === 'og:description' && Boolean(tag.content)),
      `${path} must set og:description`,
    ).toBe(true);
  }
});

test('notePreview collapses whitespace and truncates long Note bodies', () => {
  expect(notePreview('')).toBe('');
  expect(notePreview('  hello\n\tworld  ')).toBe('hello world');

  const longBody = 'word '.repeat(50);
  const preview = notePreview(longBody);
  expect(preview.length).toBeLessThanOrEqual(160);
  expect(preview.endsWith('…')).toBe(true);
});
