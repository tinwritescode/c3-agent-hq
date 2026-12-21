import { expect, test } from 'vitest';

test.only('is the only test that runs', () => {
  expect(1 + 1).toBe(2);
});
