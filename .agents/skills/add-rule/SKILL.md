---
name: add-rule
description: Add a convention to docs/rules/ together with its automated enforcer (oxlint, eslint, test, or CI) and verify it with rules:check. Use when codifying a new architectural, lint, testing, security, or workflow convention.
---

# Add a rule

Add a rule in `docs/rules/` backed by a real enforcer so the convention cannot drift on paper (ADR 0006).

## Read first

- `docs/rules/README.md`
- `tools/oxc/README.md` (when enforcing with oxlint or ESLint)
- `docs/adr/0006-every-rule-has-an-enforcer.md`

## Steps

1. **Choose the topic file**
   - Topic files live directly in `docs/rules/` (no subdirectories): `api-*.md` for the API, `web-*.md` for the web app and its libraries, unprefixed for the whole repo.
   - To start a new topic, create `docs/rules/<topic>.md` with YAML frontmatter containing `title` and `description`. No registration is needed: `rules:check`, Starlight (`apps/docs`), and `AGENTS.md` discover it by file name.

2. **Build the enforcer first and prove it catches the Bad example**
   Pick the strongest enforcer available (use `manual` alone, and only when no tool can check the rule):

   - **`oxlint:<plugin>/<rule>`** (preferred for syntax/scope checks):
     - Built-in or existing plugin rule: turn it on in `.oxlintrc.jsonc` (globally or in `overrides`), then add a fixture in `tools/oxc/test/fixtures/` and a test row in `tools/oxc/test/lint-config.spec.ts`.
     - New local `c3/*` rule:
       1. Implement `tools/oxc/src/rules/<rule-name>.ts` with `defineRule` from `@oxlint/plugins`. Keep it compatible with Node's type stripping: include `.ts` on relative imports and avoid enums, namespaces, and parameter properties. Put what to do instead in the diagnostic message.
       2. Add unit tests in `tools/oxc/src/rules/<rule-name>.spec.ts` using `RuleTester` from `../../test/rule-tester.ts`.
       3. Register it in `tools/oxc/src/index.ts`.
       4. Enable `"c3/<rule-name>": "error"` in `.oxlintrc.jsonc` (or inside `overrides`).
       5. Add a fixture in `tools/oxc/test/fixtures/` and a row in `tools/oxc/test/lint-config.spec.ts`.
   - **`eslint:<plugin>/<rule>`** (only when type information is required and oxlint JS plugins cannot run the rule):
     - Enable in `eslint.config.mjs` and assert it in `tools/oxc/test/lint-config.spec.ts`.
   - **`test:<path>#<test name>`**:
     - Write a non-skipped test whose literal name in source matches `<test name>` (or Go `TestName`). Watch it fail on the Bad example before passing on the repo.
   - **`ci:<job>` or `ci:<job>#<step name>`**:
     - Add or verify a failing job/step in `.github/workflows/ci.yml` that runs on `pull_request`.

3. **Document the rule in `docs/rules/<topic>.md`**
   - Add a second-level heading in `kebab-case` (`## <rule-id>`).
   - Follow the exact required sections (`tools/rules/src/rule-file.ts` validates them):
     ````md
     ## <rule-id>

     What to do, in one or two sentences.

     **Reason:** What goes wrong otherwise.

     **Enforcer:** `oxlint:c3/<rule-name>`

     **Bad**

     ```ts
     // violating example
     ```

     **Good**

     ```ts
     // compliant example
     ```
     ````
   - Separate multiple enforcers with a comma.
   - Refer to other files in inline code (`` `apps/web/bundle-budgets.ts` ``), not relative markdown links, because GitHub and Starlight resolve relative links differently.

4. **Check that `rules:check` and the docs build pass**
   - `bunx nx run rules:check` validates every topic file and verifies every named enforcer exists.
   - `apps/docs` renders `docs/rules/*.md` directly, so building `docs` verifies frontmatter and Markdown rendering too.

## Verify

```bash
bun run fmt
bunx nx run rules:check
bunx nx run oxc:test
bunx nx affected -t generate:check lint lint:eslint typecheck test build budget:check
```
