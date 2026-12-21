import { describe, expect, test } from 'vitest';

import { ApiError } from '../errors';

import { remainingSeconds } from './rate-limit';
import { retryDelay, shouldRetry } from './retry-policy';

describe('retry-policy', () => {
  test('does not retry on the server', () => {
    expect(typeof document).toBe('undefined');
    expect(shouldRetry(0, new ApiError({ kind: 'server', status: 503, requestId: 'req-1' }))).toBe(
      false,
    );
    expect(shouldRetry(0, new ApiError({ kind: 'network', requestId: 'req-2' }))).toBe(false);
    expect(
      shouldRetry(
        0,
        new ApiError({ kind: 'rate-limited', retryAfterMs: 2000, requestId: 'req-3' }),
      ),
    ).toBe(false);
  });

  test('backs off exponentially for server and network failures and honors Retry-After on 429', () => {
    const serverError = new ApiError({ kind: 'server', status: 503, requestId: 'req-1' });
    const networkError = new ApiError({ kind: 'network', requestId: 'req-2' });
    const rateLimitedError = new ApiError({
      kind: 'rate-limited',
      retryAfterMs: 7500,
      requestId: 'req-3',
    });

    expect([0, 1, 2, 3, 4, 5, 6].map((attempt) => retryDelay(attempt, serverError))).toEqual([
      1000, 2000, 4000, 8000, 16_000, 30_000, 30_000,
    ]);
    expect([0, 1, 2].map((attempt) => retryDelay(attempt, networkError))).toEqual([
      1000, 2000, 4000,
    ]);
    expect([0, 1, 2].map((attempt) => retryDelay(attempt, rateLimitedError))).toEqual([
      7500, 7500, 7500,
    ]);
  });

  test('remainingSeconds rounds up whole seconds and clamps at zero', () => {
    expect(remainingSeconds(10_000, 7000)).toBe(3);
    expect(remainingSeconds(10_000, 7001)).toBe(3);
    expect(remainingSeconds(10_000, 9999)).toBe(1);
    expect(remainingSeconds(10_000, 10_000)).toBe(0);
    expect(remainingSeconds(10_000, 12_500)).toBe(0);
  });
});
