import { describe, expect, test } from 'vitest';

import { CsvRowCounter } from './csv-row-counter';

describe('CsvRowCounter', () => {
  test('excludes the header row and counts empty exports as zero', () => {
    const counter = new CsvRowCounter();
    expect(counter.push('id,owner_id,title,body,version,created_at,updated_at\n')).toBe(0);
    expect(counter.finish()).toBe(0);
  });

  test('counts rows with embedded newlines and escaped quotes across arbitrary chunk splits', () => {
    const csv = [
      'id,owner_id,title,body,version,created_at,updated_at',
      '1,alice,"Hello, ""World""","Line 1\nLine 2\nLine 3",1,2026-12-21T00:00:00Z,2026-12-21T00:00:00Z',
      '2,alice,"Second ""Note""","Plain body",2,2026-12-21T00:01:00Z,2026-12-21T00:01:00Z',
      '3,alice,TrailingWithoutNewline,"Quoted ""last""\nline",1,2026-12-21T00:02:00Z,2026-12-21T00:02:00Z',
    ].join('\n');

    // Feed 3 characters at a time so quotes, escaped "" pairs, and newlines split across chunks.
    const counter = new CsvRowCounter();
    for (let i = 0; i < csv.length; i += 3) {
      counter.push(csv.slice(i, i + 3));
    }
    expect(counter.finish()).toBe(3);
  });
});
