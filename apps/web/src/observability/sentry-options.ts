import type { BrowserOptions } from '@sentry/react';

type SharedOptions = Pick<BrowserOptions, 'dataCollection'>;
type SentSpan = Parameters<NonNullable<BrowserOptions['beforeSendSpan']>>[0];

/** What both the browser and the server may send. Everything left out here would be collected. */
export const privacyOptions = {
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    databaseQueryData: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    queues: false,
  },
} satisfies SharedOptions;

/** The start of `[aria-label="…"]` in the selector Sentry writes for an element. */
const SELECTOR_ATTRIBUTE = /\[[\w-]+=".*/su;

/** Strips query parameters and hash fragments from http(s) URLs in span attributes (e.g. LoAF script URLs). */
const URL_QUERY_OR_HASH = /(https?:\/\/[^\s?#]+)[?#][^\s]*/gu;

function scrubSpanText(value: string): string {
  return value.replace(SELECTOR_ATTRIBUTE, '').replace(URL_QUERY_OR_HASH, '$1');
}

/**
 * Cuts selectors before their first attribute and strips query/hash strings from URLs in span
 * attributes. Web Vitals name the element they measured by its label, title or alt text (which can
 * be a Note title), and Long Animation Frame spans attach script/document URLs with query strings.
 */
export function withoutElementLabels(span: SentSpan): SentSpan {
  span.name = scrubSpanText(span.name);
  for (const [key, value] of Object.entries(span.attributes)) {
    if (typeof value === 'string') {
      span.attributes[key] = scrubSpanText(value);
    }
  }
  return span;
}
