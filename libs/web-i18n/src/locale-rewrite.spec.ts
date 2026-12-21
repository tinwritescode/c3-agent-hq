import { describe, expect, test } from 'vitest';

import { localeRewrite } from './locale-rewrite';
import { setTestLocale } from './testing';

const url = (path: string) => new URL(path, 'http://web.test');

describe('the path the router matches', () => {
  test.each([
    ['English has no prefix', '/notes', '/notes'],
    ['Vietnamese', '/vi/notes?q=a#top', '/notes?q=a#top'],
    ['the locale alone', '/vi', '/'],
    ['in capitals', '/VI/notes', '/notes'],
    ['English, spelled out', '/en/notes', '/notes'],
    ['a locale we do not have', '/fr/notes', '/notes'],
    ['a locale we do not have, with its region', '/pt-BR/notes', '/notes'],
    ['a locale we do not have, alone', '/fr', '/'],
    // `//evil.example` as a link or a redirect leads to another site.
    ['a second slash after the locale', '/fr//evil.example', '/evil.example'],
    ['a second slash after ours', '/vi//evil.example', '/evil.example'],
    ['a page that only starts like a locale', '/note', '/note'],
    ['a page below the first segment', '/notes/vi', '/notes/vi'],
  ])('%s: %s is %s', (_name, publicPath, path) => {
    expect(localeRewrite.input({ url: url(publicPath) }).href).toBe(url(path).href);
  });
});

describe('the address the browser shows', () => {
  test('English adds nothing', () => {
    setTestLocale('en');
    expect(localeRewrite.output({ url: url('/notes?q=a#top') }).href).toBe(
      'http://web.test/notes?q=a#top',
    );
  });

  test('Vietnamese keeps its prefix', () => {
    setTestLocale('vi');
    expect(localeRewrite.output({ url: url('/notes?q=a#top') }).href).toBe(
      'http://web.test/vi/notes?q=a#top',
    );
  });
});
