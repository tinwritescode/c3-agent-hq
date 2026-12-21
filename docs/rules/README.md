---
title: Rules
description: Every convention in this repo, why it exists and what enforces it.
sidebar:
  label: How rules work
  order: 0
---

One file holds one topic. Its name says who it applies to: `api-*` for the API, `web-*` for the web app and its libraries, and no prefix for the whole repo.

Cite a rule as `<topic>/<id>`: `api-migrations/deprecate-before-drop` is the `deprecate-before-drop` heading in `docs/rules/api-migrations.md`.

CI fails when a rule names an enforcer that does not exist (ADR 0006). Run the same check with `bunx nx run rules:check`.

## Add a rule

1. Pick the topic file, or create one with a `title` and a `description`. A new file needs no registration: the check, the docs site and the `AGENTS.md` files find it by its name.
2. Build the enforcer and watch it fail on the bad example. `tools/oxc/README.md` explains how to write a lint rule.
3. Add the rule in the format below, then run `bunx nx run rules:check`.

Every second-level heading in a topic file is the kebab-case id of a rule:

````md
## deprecate-before-drop

What to do, in one or two sentences.

**Reason:** What goes wrong otherwise.

**Enforcer:** `test:apps/api/src/example.spec.ts#name of the test`

**Bad**

```sql
DROP TABLE notes;
```

**Good**

```sql
COMMENT ON TABLE notes IS 'DEPRECATED: unused since v1.2.0';
```
````

Rule files are read on GitHub and on the docs site, where relative links differ, so name other files as code instead of linking to them.

## Enforcers

| Enforcer                             | The check requires                                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `oxlint:<plugin>/<rule>`             | The rule is on in `.oxlintrc.jsonc`, for all files or in an override                                              |
| `eslint:<plugin>/<rule>`             | The rule is on in `eslint.config.mjs`                                                                             |
| `test:<path>#<test name>`            | The file has a test with that name as written in the source, and it is not skipped. A Go test is named `TestName` |
| `ci:<job>` or `ci:<job>#<step name>` | A workflow that runs on pull requests has that job and step, and both can fail the build                          |
| `manual`                             | Nothing: a reviewer enforces it. Use it alone, and only when no tool can check the rule                           |

List several enforcers with a comma between them.
