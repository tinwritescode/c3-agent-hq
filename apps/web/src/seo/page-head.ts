const MAX_PREVIEW_CHARS = 160;

export interface PageHeadOptions {
  readonly title: string;
  readonly description: string;
  readonly type?: 'website' | 'article';
}

/** Builds consistent `<title>` and Open Graph / Twitter preview metadata for a route's `head`. */
export function pageHead({ title, description, type = 'website' }: PageHeadOptions) {
  return {
    meta: [
      { title },
      { name: 'description', content: description },
      { property: 'og:title', content: title },
      { property: 'og:description', content: description },
      { property: 'og:type', content: type },
      { name: 'twitter:card', content: 'summary' },
      { name: 'twitter:title', content: title },
      { name: 'twitter:description', content: description },
    ],
  };
}

/** Turns a Note body into a single-line meta description preview. */
export function notePreview(body: string | undefined): string {
  const collapsed = (body ?? '').replaceAll(/\s+/g, ' ').trim();
  if (collapsed === '') {
    return '';
  }
  const chars = Array.from(collapsed);
  if (chars.length <= MAX_PREVIEW_CHARS) {
    return collapsed;
  }
  return `${chars
    .slice(0, MAX_PREVIEW_CHARS - 1)
    .join('')
    .trimEnd()}…`;
}
