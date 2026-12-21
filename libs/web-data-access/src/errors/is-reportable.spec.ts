import { expect, test } from 'vitest';

import { ApiError, type ApiFailure, isReportable } from './index';

const requestId = 'req-1';

test.for<[ApiFailure, boolean]>([
  [{ kind: 'precondition-required', requestId }, true],
  [{ kind: 'rejected', status: 415, requestId }, true],
  [{ kind: 'server', status: 503, requestId }, true],
  [{ kind: 'network', requestId }, true],
  [{ kind: 'unauthorized', requestId }, false],
  [{ kind: 'forbidden', requestId }, false],
  [{ kind: 'not-found', requestId }, false],
  [{ kind: 'conflict', status: 412, requestId }, false],
  [{ kind: 'invalid', fields: [], requestId }, false],
  [{ kind: 'rate-limited', retryAfterMs: 1000, requestId }, false],
])('$0.kind is reported: $1', ([failure, expected]) => {
  expect(isReportable(new ApiError(failure))).toBe(expected);
});

test('an error that is not from the API is a bug of ours, unless it was cancelled', () => {
  expect(isReportable(new TypeError('x is undefined'))).toBe(true);
  expect(isReportable(new DOMException('cancelled', 'AbortError'))).toBe(false);
});

test('the message leaves out what the API said, which may quote a Note', () => {
  const error = new ApiError({ kind: 'server', status: 500, requestId, detail: 'title "Diary"' });
  expect(error.message).toBe('the request failed: server');
  expect(error.failure.detail).toBe('title "Diary"');
});
