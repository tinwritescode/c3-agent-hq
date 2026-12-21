import { HttpResponse } from 'msw';

import type { ApiProblem } from './generated/problems.gen';
import type { ResponseHeaderName } from './generated/response-headers.gen';

/** The problem+json answer the API gives, for a test handler: `handleListNotes(() => problemResponse(...))`. */
export function problemResponse(
  problem: ApiProblem,
  headers: Partial<Record<ResponseHeaderName, string>> = {},
): Response {
  return new HttpResponse(JSON.stringify(problem), {
    status: problem.status,
    headers: { ...headers, 'Content-Type': 'application/problem+json' },
  });
}
