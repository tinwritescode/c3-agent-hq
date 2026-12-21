# AGENTS.md

C3 TS, an Nx monorepo on Bun workspaces: a NestJS API, a TanStack Start web app, a Go engine, a docs site and shared libraries. `bunx nx show projects` lists the projects.

## Before you edit

1. Read the rules for the files you will touch. In `docs/rules/`, a file name says who it applies to: `api-*.md` for the API, `web-*.md` for the web app and its libraries, no prefix for everything.
2. In `apps/<app>`, read its `AGENTS.md`.
3. For a domain term, use the word `GLOSSARY.md` gives it. For the reason behind a design, see `docs/adr/`.

Before you add or change a rule, read `docs/rules/README.md`.

## Before you finish

Run `bun run fmt`, then `bunx nx run rules:check`, then `bunx nx affected -t generate:check lint lint:eslint typecheck test build budget:check`. CI runs the same checks.

- Tests against PostgreSQL are skipped unless `TEST_DATABASE_URL` is set. Point it at a throwaway PostgreSQL 16 database.
- `affected` does not run the E2E tests. After changing the web app or an endpoint it uses, run `bunx nx run web-e2e:e2e` with `TEST_DATABASE_URL` set. It creates and drops its own database.
- Component and E2E tests need Chromium: `bunx playwright install chromium`, once per machine.
- After changing a Dockerfile, `docker-compose.yml` or a root config that a project extends, also run `bunx nx run <project>:docker-build` and `bunx nx run web-e2e:e2e:compose`. The images copy those files by name.

## Traps

- Every project's `tsconfig.json` gets its strictness from `tsconfig.base.json`. Only the API extends the root `tsconfig.json`, which Vercel and Bun read from the repo root; keep `api/index.ts` and `vercel.json` there too.
- TypeScript stays on 6.x (ADR 0005), although npm's latest is 7.x.
- A target that runs API source needs `dependsOn: ["prisma:generate"]`. Your worktree already has the generated client and hides the mistake; CI does not.

## Agent skills

Project skills live in `.agents/skills/` (`.claude/skills` links to it). Follow the matching skill for common changes:

- `add-route` — add a route in `apps/web`
- `add-web-feature` — add a `libs/web-feature-*` library or a component in one
- `add-api-endpoint` — add a C3 TS Extension endpoint in `apps/api`
- `regenerate-contract` — regenerate `@c3/api-contract` from the API's OpenAPI document
- `add-rule` — add a rule in `docs/rules/` with its enforcer
- `add-migration` — add a forward-only Prisma SQL migration in `apps/api`

### Issue tracker

Issues live in GitHub Issues for `tinwritescode/c3-agent-hq`, managed with `gh`; blocking edges use GitHub's native issue dependencies. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root, created lazily. See `docs/agents/domain.md`.
