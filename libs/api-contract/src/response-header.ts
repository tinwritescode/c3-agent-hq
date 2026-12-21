import type { ResponseHeaderName } from './generated/response-headers.gen';

/** Reads a response header the API documents; an unknown or misspelled name fails typecheck. */
export function responseHeader(response: Response, name: ResponseHeaderName): string | null {
  return response.headers.get(name);
}
