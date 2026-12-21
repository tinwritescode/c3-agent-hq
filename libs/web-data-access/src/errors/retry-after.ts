import { responseHeader } from '@c3/api-contract';

const DEFAULT_MS = 1000;

/** `Retry-After` holds seconds from the API, and may hold an HTTP date from a proxy. */
export function retryAfterMs(response: Response): number {
  const value = responseHeader(response, 'Retry-After')?.trim();
  if (value === undefined || value === '') {
    return DEFAULT_MS;
  }
  const seconds = Number(value);
  const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(wait) ? Math.max(0, wait) : DEFAULT_MS;
}
