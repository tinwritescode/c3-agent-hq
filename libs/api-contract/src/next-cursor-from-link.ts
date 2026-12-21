/**
 * Reads the `cursor` query parameter from an RFC 8288 `Link` header's `rel="next"` target.
 * Returns `undefined` when the header is missing, has no `next` relation, or carries no cursor.
 */
export function nextCursorFromLink(linkHeader: string | null | undefined): string | undefined {
  if (!linkHeader) {
    return undefined;
  }
  for (const part of linkHeader.split(',')) {
    const match = /^<([^>]+)>(.*)$/.exec(part.trim());
    if (!match) {
      continue;
    }
    const [, target, rawParams = ''] = match;
    if (!target || !hasNextRel(rawParams)) {
      continue;
    }
    try {
      const url = new URL(target, 'http://localhost');
      const cursor = url.searchParams.get('cursor');
      if (cursor !== null && cursor !== '') {
        return cursor;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function hasNextRel(rawParams: string): boolean {
  for (const param of rawParams.split(';')) {
    const match = /^\s*rel\s*=\s*(?:"([^"]*)"|([^\s;]+))\s*$/i.exec(param);
    const rel = match?.[1] ?? match?.[2];
    if (rel?.split(/\s+/).some((token) => token.toLowerCase() === 'next')) {
      return true;
    }
  }
  return false;
}
