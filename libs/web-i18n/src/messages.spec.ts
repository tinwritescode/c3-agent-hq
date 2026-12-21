import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';
import { z } from 'zod';

import { baseLocale, locales } from './index';
import { messageAreas } from './vite';

const MESSAGES = join(import.meta.dirname, '../messages');
const GLOSSARY = join(import.meta.dirname, '../../../docs/rules/web-i18n.md');

/** One text, or one per case, such as `{ "countPlural=one": "{count} Note" }`. */
const messageSchema = z.union([
  z.string().transform((text) => ({ '*': text })),
  z
    .tuple([z.object({ match: z.record(z.string(), z.string()) })])
    .transform(([{ match }]) => match),
]);
const messagesSchema = z.record(z.string(), messageSchema);

type Message = z.infer<typeof messageSchema>;

const areas = messageAreas();

function messagesOf(area: string, locale: string): ReadonlyMap<string, Message> {
  const file = join(MESSAGES, area, `${locale}.json`);
  return new Map(Object.entries(messagesSchema.parse(JSON.parse(readFileSync(file, 'utf8')))));
}

function textOf(message: Message = {}): string {
  return Object.values(message).join(' ');
}

function placeholdersOf(message: Message | undefined): string[] {
  return [...new Set(textOf(message).match(/\{\w+\}/g))].toSorted();
}

/** Whether one of the cases applies when no other does: `countPlural=other`, or `status=*`. */
function hasTextForTheRest(message: Message): boolean {
  return Object.keys(message).some((key) =>
    key.split(',').every((condition) => /(?:^|=)\s*(?:\*|other)\s*$/.test(condition)),
  );
}

interface Term {
  readonly english: RegExp;
  readonly vietnamese: string;
}

/** The table in the rule file, longest term first: "Note Export" is one term, not "Note". */
function glossary(): Term[] {
  const [, section = ''] = readFileSync(GLOSSARY, 'utf8').split('## vietnamese-terms');
  return [...section.matchAll(/^\| ([A-Z][\w ]+?) +\| ([^|]+?) +\|$/gm)]
    .map(([, english = '', vietnamese = '']) => ({ english, vietnamese }))
    .filter(({ english }) => english !== 'English')
    .toSorted((a, b) => b.english.length - a.english.length)
    .map(({ english, vietnamese }) => ({
      english: new RegExp(String.raw`\b${english}s?\b`, 'g'),
      vietnamese,
    }));
}

/** The Vietnamese terms that a translation of `text` must contain. */
function termsIn(text: string, terms: readonly Term[]): string[] {
  let rest = text;
  return terms.flatMap(({ english, vietnamese }) => {
    const without = rest.replaceAll(english, '');
    const isUsed = without !== rest;
    rest = without;
    return isUsed ? [vietnamese] : [];
  });
}

describe.each(areas)('messages/%s', (area) => {
  const base = messagesOf(area, baseLocale);

  test('every text has its area as prefix', () => {
    const prefix = `${area.replaceAll('-', '_')}_`;
    expect([...base.keys()].filter((key) => !key.startsWith(prefix))).toEqual([]);
  });

  test.each(locales)('every text exists in "%s"', (locale) => {
    const messages = messagesOf(area, locale);
    expect([...messages.keys()].toSorted()).toEqual([...base.keys()].toSorted());
    for (const [key, message] of messages) {
      expect.soft(Object.values(message), key).not.toContainEqual(expect.stringMatching(/^\s*$/));
      // Without one, Paraglide shows the key.
      expect.soft(hasTextForTheRest(message), key).toBe(true);
    }
  });

  test.each(locales)('every text in "%s" uses the same values', (locale) => {
    const messages = messagesOf(area, locale);
    for (const [key, message] of base) {
      expect.soft(placeholdersOf(messages.get(key)), key).toEqual(placeholdersOf(message));
    }
  });
});

test('no text is defined twice', () => {
  // The later file would win, without a word.
  const keys = areas.flatMap((area) => [...messagesOf(area, baseLocale).keys()]);
  expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
});

test('Vietnamese uses the terms of the glossary', () => {
  const terms = glossary();
  expect(terms.length).toBeGreaterThan(0);
  for (const area of areas) {
    const vietnamese = messagesOf(area, 'vi');
    for (const [key, message] of messagesOf(area, 'en')) {
      for (const term of termsIn(textOf(message), terms)) {
        expect.soft(textOf(vietnamese.get(key)).toLowerCase(), key).toContain(term);
      }
    }
  }
});
