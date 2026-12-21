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

/**
 * Cuts selectors before their first attribute. Web Vitals name the element they measured by its
 * label, title or alt text, which can be the title of a Note.
 */
export function withoutElementLabels(span: SentSpan): SentSpan {
  span.name = span.name.replace(SELECTOR_ATTRIBUTE, '');
  for (const [key, value] of Object.entries(span.attributes)) {
    if (typeof value === 'string') {
      span.attributes[key] = value.replace(SELECTOR_ATTRIBUTE, '');
    }
  }
  return span;
}
