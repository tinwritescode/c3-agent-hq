import type { FieldError } from './api-failure';

export interface MappedFieldErrors<TField extends string> {
  /** Messages grouped by matching form field name. */
  readonly fields: Partial<Record<TField, readonly string[]>>;
  /** Messages whose `location` was missing or matched no field in the form. */
  readonly unmapped: readonly string[];
}

const BODY_PREFIX = 'body.';

/**
 * Maps 422 problem details (`body.title`, `body.body`) onto the fields of a form.
 * Any entry that does not match a known field stays in `unmapped` so nothing is dropped.
 */
export function mapFieldErrors<TField extends string>(
  errors: readonly FieldError[],
  knownFields: readonly TField[],
): MappedFieldErrors<TField> {
  const grouped = new Map<TField, string[]>();
  const unmapped: string[] = [];

  for (const { location, message } of errors) {
    const fieldName = location?.startsWith(BODY_PREFIX)
      ? location.slice(BODY_PREFIX.length)
      : location;
    const matched = knownFields.find((field) => field === fieldName);

    if (matched !== undefined) {
      const existing = grouped.get(matched);
      if (existing === undefined) {
        grouped.set(matched, [message]);
      } else {
        existing.push(message);
      }
    } else {
      unmapped.push(message);
    }
  }

  const fields: Partial<Record<TField, readonly string[]>> = {};
  for (const [field, messages] of grouped) {
    fields[field] = messages;
  }
  return { fields, unmapped };
}
