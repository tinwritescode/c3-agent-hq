import { localeRewrite } from '@c3/web-i18n';

export const DEFAULT_RETURN_PATH = '/notes';
const APP_ORIGIN = 'http://app.local';

/** True when `pathname` (already stripped of any locale prefix by the router) is the sign-in route. */
export function isSignInPathname(pathname: string): boolean {
  return pathname === '/sign-in' || pathname.startsWith('/sign-in/');
}

/**
 * Keeps a post-sign-in return path on this app, without a locale prefix and never looping back to
 * `/sign-in`. Rejects external origins, protocol-relative URLs, backslashes and control characters.
 */
export function safeReturnPath(
  candidate: string | undefined,
  fallback: string = DEFAULT_RETURN_PATH,
): string {
  if (
    candidate === undefined ||
    !candidate.startsWith('/') ||
    candidate.startsWith('//') ||
    candidate.includes('\\') ||
    hasControlChar(candidate)
  ) {
    return fallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate, APP_ORIGIN);
  } catch {
    return fallback;
  }
  if (parsed.origin !== APP_ORIGIN) {
    return fallback;
  }

  const normalized = localeRewrite.input({ url: parsed });
  if (isSignInPathname(normalized.pathname)) {
    return fallback;
  }
  return `${normalized.pathname}${normalized.search}${normalized.hash}`;
}

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}
