# API contract

`@c3/api-contract` is everything the web side knows about the API, generated from the API's OpenAPI document (ADR 0003). Never write a request type, response type, API schema or query key by hand; the `c3/no-hand-written-contract` lint rule reports them.

| Import                         | Holds                                                                                          |
| ------------------------------ | ---------------------------------------------------------------------------------------------- |
| `@c3/api-contract`             | SDK functions, request/response types, `ApiProblem`, response header types, `responseHeader()` |
| `@c3/api-contract/react-query` | Query and mutation options, infinite options for cursor lists, query keys                      |
| `@c3/api-contract/zod`         | Zod schemas for request bodies (forms) and responses, `zApiProblem`                            |
| `@c3/api-contract/msw`         | MSW handlers for tests, one per operation (`handleListNotes`), and `problemResponse()`         |

After changing an endpoint or DTO in `apps/api`, run `bunx nx run api-contract:generate` and commit `src/generated`. CI runs `api-contract:generate:check` and fails when the committed code is not what the document produces. Neither needs a database.

## Using it

- Pass the API's origin and token with `client.setConfig({ baseUrl, auth })`. `client` is one object per process: on a server, give each request its own `createClient(createConfig(...))` and pass it as `options.client`, or one user's token serves another.
- The query key contains `baseUrl`. Server and browser must use the same one, or hydrated queries miss the cache.
- Invalidate every page and filter of a list with its bare key, such as `listNotesQueryKey()`; it matches the infinite list too.
- A failed query or mutation throws the problem+json body. The response (and headers such as `Retry-After`) is only on the SDK function's result, `const { error, response } = await updateNote(...)`.
- A network failure throws the `fetch` error, not a problem. Check with `zApiProblem.safeParse(error)` where both can happen.
