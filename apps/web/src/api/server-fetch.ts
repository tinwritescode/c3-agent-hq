/**
 * A `fetch` that sends the API's requests to `internalUrl`. The client still builds them for the
 * public address: that one is in the query keys, so server and browser must agree on it.
 */
export function apiFetch(internalUrl: string | undefined): typeof fetch {
  if (internalUrl === undefined) {
    return fetch;
  }
  const send = (...args: Parameters<typeof fetch>) => {
    const request = new Request(...args);
    const { pathname, search } = new URL(request.url);
    return fetch(new Request(new URL(`${pathname}${search}`, internalUrl), request));
  };
  // Bun's types, which reach this project, give `fetch` a property of its own.
  return Object.assign(send, fetch);
}
