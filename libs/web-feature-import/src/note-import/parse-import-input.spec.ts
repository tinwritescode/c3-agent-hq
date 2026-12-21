import { expect, test } from 'vitest';

import { MAX_IMPORT_ITEMS, parseImportInput } from './parse-import-input';

test('parses a JSON array of Notes', () => {
  const result = parseImportInput(
    JSON.stringify([{ title: '  Groceries ', body: 'Milk and eggs' }, { title: 'Ideas' }]),
  );

  expect(result).toEqual({
    kind: 'ok',
    items: [
      { title: 'Groceries', body: 'Milk and eggs' },
      { title: 'Ideas', body: '' },
    ],
  });
});

test('parses a JSON object with an items array', () => {
  const result = parseImportInput(JSON.stringify({ items: [{ title: 'Spec', body: 'Details' }] }));

  expect(result).toEqual({
    kind: 'ok',
    items: [{ title: 'Spec', body: 'Details' }],
  });
});

test('parses an RFC 4180 CSV including C3 Note Export columns', () => {
  const csv = [
    '\uFEFFid,owner_id,title,body,version,created_at,updated_at',
    '1,owner-1,"Groceries","Milk, ""fresh""\nand eggs",1,2026-01-01T00:00:00Z,2026-01-01T00:00:00Z',
    '2,owner-1,Ideas,,1,2026-01-01T00:00:00Z,2026-01-01T00:00:00Z',
  ].join('\r\n');

  expect(parseImportInput(csv)).toEqual({
    kind: 'ok',
    items: [
      { title: 'Groceries', body: 'Milk, "fresh"\nand eggs' },
      { title: 'Ideas', body: '' },
    ],
  });
});

test('validates Unicode code point limits matching the API', () => {
  // 120 astral-plane emoji = 120 code points (240 UTF-16 code units): must pass.
  const okTitle = '🚀'.repeat(120);
  expect(parseImportInput(JSON.stringify([{ title: okTitle }]))).toEqual({
    kind: 'ok',
    items: [{ title: okTitle, body: '' }],
  });

  // 121 code points: must fail at item 1.
  const tooLongTitle = '🚀'.repeat(121);
  expect(parseImportInput(JSON.stringify([{ title: tooLongTitle }]))).toEqual({
    kind: 'invalid',
    reason: 'invalid-item',
    itemIndex: 1,
  });
});

test('reports malformed JSON, missing title column, empty batches, and oversized batches', () => {
  expect(parseImportInput('   ')).toEqual({ kind: 'empty' });
  expect(parseImportInput('{not json')).toEqual({ kind: 'invalid', reason: 'malformed-json' });
  expect(parseImportInput('name,body\nA,B')).toEqual({
    kind: 'invalid',
    reason: 'missing-title-column',
  });
  expect(parseImportInput('[]')).toEqual({ kind: 'invalid', reason: 'empty-batch' });
  expect(parseImportInput('title,body\n')).toEqual({ kind: 'invalid', reason: 'empty-batch' });

  const tooMany = Array.from({ length: MAX_IMPORT_ITEMS + 1 }, (_, i) => ({
    title: `Note ${i + 1}`,
  }));
  expect(parseImportInput(JSON.stringify(tooMany))).toEqual({
    kind: 'invalid',
    reason: 'too-many-items',
    max: MAX_IMPORT_ITEMS,
  });
});
