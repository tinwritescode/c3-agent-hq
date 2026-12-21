import { createTransport } from '@sentry/react';
import { z } from 'zod';

import type { BrowserSdkOptions } from '../observability/browser-sdk';

const itemHeaderSchema = z.object({ type: z.string() });
const attributesSchema = z.record(z.string(), z.object({ value: z.unknown() }));
const spansSchema = z.object({
  items: z.array(z.object({ name: z.string(), attributes: attributesSchema })),
});
const errorSchema = z.object({
  exception: z.object({ values: z.array(z.object({ type: z.string(), value: z.string() })) }),
  tags: z.record(z.string(), z.unknown()).optional(),
});

/** A Sentry transport that keeps every envelope as the text the SDK would have sent. */
export function createFakeSentry() {
  const envelopes: string[] = [];

  /** An envelope is a header line, then a header and a payload line for each item. */
  const payloads = (type: string): unknown[] =>
    envelopes.flatMap((envelope): unknown[] => {
      const lines = envelope.split('\n').slice(1);
      return lines.flatMap((line, index): unknown[] => {
        if (
          index % 2 === 0 &&
          line !== '' &&
          itemHeaderSchema.parse(JSON.parse(line)).type === type
        ) {
          const payload: unknown = JSON.parse(lines[index + 1] ?? 'null');
          return [payload];
        }
        return [];
      });
    });

  const transport: NonNullable<BrowserSdkOptions['transport']> = (options) =>
    createTransport(options, ({ body }) => {
      envelopes.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
      return Promise.resolve({ statusCode: 200 });
    });

  return {
    transport,
    text: () => envelopes.join('\n'),
    errors: () => payloads('event').map((payload) => errorSchema.parse(payload)),
    spans: () => payloads('span').flatMap((payload) => spansSchema.parse(payload).items),
  };
}
