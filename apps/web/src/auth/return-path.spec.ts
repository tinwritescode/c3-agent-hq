import { expect, test } from 'vitest';

import { DEFAULT_RETURN_PATH, safeReturnPath } from './return-path';

test('keeps app-relative paths with query strings and hashes, without locale prefixes', () => {
  expect(safeReturnPath('/notes')).toBe('/notes');
  expect(safeReturnPath('/notes?q=milk&limit=20#top')).toBe('/notes?q=milk&limit=20#top');
  expect(safeReturnPath('/vi/notes?q=milk')).toBe('/notes?q=milk');
  expect(safeReturnPath('/en/notes')).toBe('/notes');
});

test('rejects external origins and redirect loops', () => {
  const unsafe = [
    undefined,
    '',
    'notes',
    'https://evil.example/notes',
    'http://evil.example/notes',
    '//evil.example/notes',
    '/\\evil.example/notes',
    'javascript:alert(1)',
    '/notes\r\nLocation: https://evil.example',
    '/sign-in',
    '/sign-in?redirect=/notes',
    '/sign-in/sso-callback',
    '/vi/sign-in',
  ];

  for (const candidate of unsafe) {
    expect(safeReturnPath(candidate)).toBe(DEFAULT_RETURN_PATH);
  }
});
