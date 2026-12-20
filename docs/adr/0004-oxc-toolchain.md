# Oxc for formatting and linting, ESLint only as a fallback

oxfmt formats everything and oxlint lints everything, including type-aware rules, replacing Biome and most of ESLint for speed. Rules oxlint cannot run (TanStack Query/Router plugins, Nx module boundaries, type-aware rules inside JS plugins) run in a minimal ESLint config that holds only those rules; `eslint-plugin-oxlint` turns off everything oxlint already covers. Each rule's doc names which tool enforces it.

## Consequences

oxlint's JS plugin support is alpha, so a plugin may move between the two tools as support changes.
