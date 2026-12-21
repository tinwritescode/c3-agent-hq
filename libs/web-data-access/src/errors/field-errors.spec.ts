import { expect, test } from 'vitest';

import { mapFieldErrors } from './field-errors';

test('maps body.<field> locations onto matching form fields', () => {
  const result = mapFieldErrors(
    [
      { location: 'body.title', message: 'Title is required' },
      { location: 'body.title', message: 'Title must be at most 120 characters' },
      { location: 'body.body', message: 'Body is too long' },
    ],
    ['title', 'body'] as const,
  );

  expect(result).toEqual({
    fields: {
      title: ['Title is required', 'Title must be at most 120 characters'],
      body: ['Body is too long'],
    },
    unmapped: [],
  });
});

test('keeps unknown or missing locations in unmapped', () => {
  const result = mapFieldErrors(
    [
      { location: 'body.extra', message: 'unexpected property' },
      { message: 'Idempotency-Key was already used with a different request payload' },
    ],
    ['title', 'body'] as const,
  );

  expect(result).toEqual({
    fields: {},
    unmapped: [
      'unexpected property',
      'Idempotency-Key was already used with a different request payload',
    ],
  });
});
