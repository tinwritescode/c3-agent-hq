import { onTestFinished } from 'vitest';

import {
  baseLocale,
  extractLocaleFromUrl,
  type Locale,
  overwriteGetLocale,
} from './generated/runtime.js';

/**
 * Shows the messages in `locale`, or in the locale of an app path, until the test ends. The page
 * that runs a component test has no locale in its address, so without this it shows English.
 */
export function setTestLocale(locale: Locale | { readonly fromPath: string }): void {
  const value =
    typeof locale === 'string' ? locale : (extractLocaleFromUrl(locale.fromPath) ?? baseLocale);
  overwriteGetLocale(() => value);
  onTestFinished(() => {
    overwriteGetLocale(() => baseLocale);
  });
}
