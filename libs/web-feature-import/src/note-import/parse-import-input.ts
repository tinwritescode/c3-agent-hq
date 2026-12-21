import type { CreateNoteImportDto } from '@c3/api-contract';
import { zCreateNoteImportDto } from '@c3/api-contract/zod';

export const MAX_IMPORT_ITEMS = 5000;

export type ImportParseResult =
  | { readonly kind: 'empty' }
  | { readonly kind: 'ok'; readonly items: CreateNoteImportDto['items'] }
  | { readonly kind: 'invalid'; readonly reason: 'malformed-json' }
  | { readonly kind: 'invalid'; readonly reason: 'missing-title-column' }
  | { readonly kind: 'invalid'; readonly reason: 'empty-batch' }
  | { readonly kind: 'invalid'; readonly reason: 'too-many-items'; readonly max: number }
  | { readonly kind: 'invalid'; readonly reason: 'invalid-item'; readonly itemIndex: number };

/**
 * Parses pasted or uploaded Notes (CSV or JSON) and validates them with the generated
 * `zCreateNoteImportDto` schema so Unicode length and batch limits match the API.
 */
export function parseImportInput(raw: string): ImportParseResult {
  const withoutBom = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const trimmed = withoutBom.trim();
  if (trimmed === '') {
    return { kind: 'empty' };
  }

  const extracted =
    trimmed.startsWith('[') || trimmed.startsWith('{')
      ? parseJsonItems(trimmed)
      : parseCsvItems(withoutBom);

  if (!extracted.ok) {
    return extracted.error;
  }

  return validateBatch(extracted.items);
}

type ExtractResult =
  | { readonly ok: true; readonly items: readonly unknown[] }
  | {
      readonly ok: false;
      readonly error: Extract<ImportParseResult, { readonly kind: 'invalid' }>;
    };

function parseJsonItems(text: string): ExtractResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: { kind: 'invalid', reason: 'malformed-json' } };
  }

  if (Array.isArray(parsed)) {
    return { ok: true, items: parsed.map(normalizeJsonItem) };
  }

  if (isRecord(parsed) && Array.isArray(parsed['items'])) {
    return { ok: true, items: parsed['items'].map(normalizeJsonItem) };
  }

  return { ok: false, error: { kind: 'invalid', reason: 'malformed-json' } };
}

function normalizeJsonItem(entry: unknown): unknown {
  if (!isRecord(entry)) {
    return entry;
  }
  const rawTitle = entry['title'];
  const rawBody = entry['body'];
  return {
    title: typeof rawTitle === 'string' ? rawTitle.trim() : rawTitle,
    body: typeof rawBody === 'string' ? rawBody.trim() : (rawBody ?? ''),
  };
}

function parseCsvItems(text: string): ExtractResult {
  const rows = parseRfc4180Csv(text).filter((row) => row.some((cell) => cell.trim() !== ''));
  const [headerRow, ...dataRows] = rows;
  if (headerRow === undefined) {
    return { ok: false, error: { kind: 'invalid', reason: 'empty-batch' } };
  }

  const headers = headerRow.map((header) => header.trim().toLowerCase());
  const titleIndex = headers.indexOf('title');
  if (titleIndex === -1) {
    return { ok: false, error: { kind: 'invalid', reason: 'missing-title-column' } };
  }
  const bodyIndex = headers.indexOf('body');

  const items = dataRows.map((row) => ({
    title: (row[titleIndex] ?? '').trim(),
    body: bodyIndex === -1 ? '' : (row[bodyIndex] ?? '').trim(),
  }));

  return { ok: true, items };
}

function validateBatch(items: readonly unknown[]): ImportParseResult {
  if (items.length === 0) {
    return { kind: 'invalid', reason: 'empty-batch' };
  }
  if (items.length > MAX_IMPORT_ITEMS) {
    return { kind: 'invalid', reason: 'too-many-items', max: MAX_IMPORT_ITEMS };
  }

  const parsed = zCreateNoteImportDto.safeParse({ items });
  if (parsed.success) {
    return { kind: 'ok', items: parsed.data.items };
  }

  const firstIssue = parsed.error.issues[0];
  const rawIndex = firstIssue?.path[1];
  const itemIndex = typeof rawIndex === 'number' ? rawIndex + 1 : 1;
  return { kind: 'invalid', reason: 'invalid-item', itemIndex };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Minimal RFC 4180 CSV parser supporting quoted fields, escaped quotes, and multiline values. */
function parseRfc4180Csv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === undefined) {
      break;
    }

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') {
        i += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}
