import { AsyncLocalStorage } from 'node:async_hooks';

import {
  baseLocale,
  extractLocaleFromUrl,
  type Locale,
  overwriteServerAsyncLocalStorage,
} from './generated/runtime.js';

const requestLocale = new AsyncLocalStorage<{ locale?: Locale; origin?: string }>();
overwriteServerAsyncLocalStorage(requestLocale);

/**
 * Runs `answer` with the locale of the request's URL, so that `m.*()` and `getLocale()` use it.
 * Each request has its own, however many the server answers at once.
 *
 * Used instead of `paraglideMiddleware`, which also rewrites and redirects: the router does that.
 */
export function withRequestLocale<T>(request: Request, answer: () => T): T {
  const { href, origin } = new URL(request.url);
  return requestLocale.run({ locale: extractLocaleFromUrl(href) ?? baseLocale, origin }, answer);
}
