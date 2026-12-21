import { expect, test } from 'vitest';

import { withoutElementLabels } from './sentry-options';

test('withoutElementLabels strips element label attributes and URL query/hash strings from spans', () => {
  const span = withoutElementLabels({
    span_id: 'span-1',
    trace_id: 'trace-1',
    start_timestamp: 0,
    status: 'ok',
    is_segment: false,
    name: 'button[aria-label="Delete secret-note"]',
    attributes: {
      'browser.script.invoker': 'http://127.0.0.1:36963/notes?q=zq-search#secret-hash',
      'code.file.path': 'http://127.0.0.1:36963/notes?q=zq-search',
      'ui.element': 'button[aria-label="Delete secret-note"]',
      'url.path': '/notes',
      'http.status_code': 200,
    },
  });

  expect(span.name).toBe('button');
  expect(span.attributes['browser.script.invoker']).toBe('http://127.0.0.1:36963/notes');
  expect(span.attributes['code.file.path']).toBe('http://127.0.0.1:36963/notes');
  expect(span.attributes['ui.element']).toBe('button');
  expect(span.attributes['url.path']).toBe('/notes');
  expect(span.attributes['http.status_code']).toBe(200);
});
