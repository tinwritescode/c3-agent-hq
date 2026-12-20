# The API owns the contract; the web client is generated

The NestJS API's OpenAPI 3.1 document is the single source of truth. `@hey-api/openapi-ts` generates the web app's SDK, Zod schemas and TanStack Query options from it, and CI fails when the generated code is out of date. Nobody hand-writes request or response types in the web app.

## Considered Options

- Orval: comparable output; hey-api was picked for its Zod and TanStack Query plugins.
- Hand-written client: drifts from the API silently.
