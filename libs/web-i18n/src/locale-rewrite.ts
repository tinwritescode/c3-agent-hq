import { deLocalizeUrl, localizeUrl } from './generated/runtime.js';

interface RewriteOptions {
  readonly url: URL;
}

/** `fr`, `pt-BR` or `zh-Hant`: a first segment that names a locale, ours or not. */
const LOCALE_SEGMENT = /^\/[a-z]{2}(?:-[a-z0-9]{2,4})?(?=\/|$)/i;

/**
 * The router's `rewrite`: routes and links never mention the locale, and the address bar always
 * shows it. A locale we do not have falls back to English, which has no prefix, and the router
 * then redirects to that address.
 */
export const localeRewrite = {
  input({ url }: RewriteOptions): URL {
    const path = deLocalizeUrl(url);
    if (path.pathname === url.pathname) {
      path.pathname = path.pathname.replace(LOCALE_SEGMENT, '');
    }
    // `//host` in a link or a redirect would lead to another site.
    path.pathname = path.pathname.replace(/^\/{2,}/, '/');
    return path;
  },
  output({ url }: RewriteOptions): URL {
    return localizeUrl(url);
  },
};
