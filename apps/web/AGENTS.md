# Web app

TanStack Start on Vite and Nitro. Read every `docs/rules/web-*.md`, plus `docs/rules/contract.md`, before you edit.

- `src/generated/route-tree.gen.ts` is not committed. `web:dev` keeps it up to date; `bunx nx run web:generate:routes` writes it once.
- Pass `client` to every generated option: `context.api` in a loader, `useApiClient()` in a component. Without it the SDK uses a global client that has no token and no address, and the query key does not match.
- `bundle-budgets.ts` limits what a first visit to each route downloads; `bunx nx run web:budget:check` prints the sizes. A loader's imports are in the shared entry, which every route downloads.
- `src/styles/app.css` names the folders Tailwind scans. `libs/web-*` is covered; classes anywhere else produce no CSS and no error.
- A thrown value reaches the browser as a plain `Error` unless `src/start.ts` has a serialization adapter for its class.
- Add a shadcn component in the UI library: `cd libs/web-ui && bunx shadcn@latest add <name> --yes`. Some come with English texts such as "Close"; lint reports them.
- `libs/web-i18n/src/generated/` is not committed. `web:dev` compiles a changed text at once, but a new folder in `messages/` needs a restart, or `bunx nx run web-i18n:generate:messages`.
- A component test shows English. Use `renderApp('/vi/notes')`, or `setTestLocale('vi')` from `@c3/web-i18n/testing`.
- The error component mounts again while the router loads, so it loses its state. Read what you need from the router.
- A blocked request, script or style is the Content Security Policy's doing: add the feature's origin in `src/security/csp-sources.ts`. The console names the directive.
- Zod compiles no parsers in the browser: `vite.config.ts` turns that off, because the policy blocks `new Function`.
