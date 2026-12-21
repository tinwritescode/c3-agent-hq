# Lint and format tooling

oxfmt formats every file and oxlint lints every TypeScript and JavaScript file ([ADR 0004](../../docs/adr/0004-oxc-toolchain.md)). This project (`oxc` in Nx) holds the repo's own oxlint rules and the tests that prove both configs do what they say.

| File                                           | Holds                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| [`.oxfmtrc.jsonc`](../../.oxfmtrc.jsonc)       | Formatting, import order, Tailwind class order                     |
| [`.oxlintrc.jsonc`](../../.oxlintrc.jsonc)     | Every lint rule oxlint can run, with a reason next to each opt-out |
| [`eslint.config.mjs`](../../eslint.config.mjs) | The fallback: only the rules oxlint cannot run                     |
| `src/`                                         | The local plugin, `c3/*`                                           |
| `test/`                                        | Tests that run the real configs on the files in `test/fixtures/`   |

```bash
bun run fmt                    # format the repo
bunx nx run-many -t lint       # oxlint, every project
bunx nx run oxc:test           # local rules and config tests
```

## Add a local rule

1. Write the rule in `src/rules/<rule-name>.ts` with `defineRule` from `@oxlint/plugins`. The API is ESLint's: `meta` plus a `create(context)` visitor. Put what to do instead in the message.
2. Test it in `src/rules/<rule-name>.spec.ts` with `RuleTester` from `test/rule-tester.ts`, as `require-disable-reason.spec.ts` does.
3. Register it in `src/index.ts`.
4. Turn it on as `c3/<rule-name>` in `.oxlintrc.jsonc`. To limit it to some files, use `overrides`.
5. Add a row with a fixture to `test/lint-config.spec.ts`, so a config change cannot silently turn it off.
6. Describe it in `docs/rules/`, with `oxlint:c3/<rule-name>` as its enforcer; see [`docs/rules/README.md`](../../docs/rules/README.md).

oxlint loads these files with Node's type stripping: import with the `.ts` extension, and use no enums, namespaces or parameter properties. A rule sees syntax and scopes, not types. A rule that needs types goes in the ESLint fallback.

## Which tool runs each plugin

Tried with oxlint 1.98.0. The config tests fail if one of these stops reporting.

| Plugin                                      | Runs in | Outcome                                                          |
| ------------------------------------------- | ------- | ---------------------------------------------------------------- |
| Nx module boundaries (`@nx/oxlint`)         | oxlint  | Works through `@nx/oxlint/boundaries-plugin`                     |
| TanStack Query, 7 of 8 rules                | oxlint  | Work as a JS plugin                                              |
| TanStack Query `no-void-query-fn`           | ESLint  | Needs type information, which oxlint does not give to JS plugins |
| TanStack Router, 3 of 4 rules               | oxlint  | Work as a JS plugin                                              |
| TanStack Router `prefer-structural-sharing` | ESLint  | Needs type information, which oxlint does not give to JS plugins |
| Local rules (`c3/*`)                        | oxlint  | Work as a JS plugin written in TypeScript                        |

`eslint-plugin-oxlint` is the last entry in `eslint.config.mjs`. It turns off every ESLint rule that oxlint already runs.

## Use the ESLint fallback in a web project

Only projects that use TanStack Query or Router need it. Add this script to the project's `package.json`; the hook, `make ci` and CI already run `lint:eslint` where it exists:

```json
{ "scripts": { "lint:eslint": "eslint ." } }
```

## Disable a rule

Name the rule and give the reason, on the narrowest scope. `c3/require-disable-reason` rejects anything else, and an unused disable is an error.

```ts
// oxlint-disable-next-line typescript/no-deprecated -- the replacement ships in v5
```
