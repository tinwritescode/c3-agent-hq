<div align="center">

# C3 TS — NestJS API, TanStack Start Web App, Go Engine & Docs

**Nx monorepo pairing a 1:1 remake of [C3](https://github.com/tinwritescode/C3) in NestJS (Bun + Prisma 7) with a TanStack Start web app, an optional Go data-plane engine, an Astro Starlight docs site, and tool-enforced rules for Notes.**

[![CI](https://github.com/tinwritescode/c3-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/tinwritescode/c3-ts/actions/workflows/ci.yml)
[![Runtime](https://img.shields.io/badge/Bun-1.4+-FBF0DF?logo=bun&logoColor=black)](https://bun.sh/)
[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Prisma](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1.0-6BA539?logo=openapiinitiative&logoColor=white)](http://localhost:8080/openapi.json)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16+-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)

</div>

---

## Overview

**C3 TS** is an Nx monorepo whose backend API is a 1:1 architectural and wire-protocol remake of [C3](https://github.com/tinwritescode/C3) written in **NestJS + TypeScript on Bun + Prisma 7**, paired with a **TanStack Start** web app, an optional **Go** engine, and **Astro Starlight** docs, designed around three core principles:

1. **Don't Reinvent the Wheel** — Compose battle-tested libraries (`@nestjs/core`, `@nestjs/swagger`, `nestjs-zod`, `zod`, `rapidoc`, `jose`, `prisma` + `@prisma/adapter-pg`, `pino`, `oxlint`, `oxfmt`) behind narrow, testable seams.
2. **Strict Separation of Concerns (SoC) & DRY** — Organize features as vertical slices (`apps/api/src/modules/note/`) where domain models and business services (`domain/`) have **zero NestJS, Express, HTTP, JWT, or Prisma imports**, wired once in a thin Composition Root (`apps/api/src/main.ts`).
3. **Production Reliability & IETF Standards** — Ship the mechanisms real production APIs require: `Idempotency-Key` deduplication (with RFC 9651 quoted strings), `ETag`/`If-Match` optimistic locking, keyset cursor pagination (wire-compatible with Go C3!), 3-tier rate limiting, advisory-locked startup migrations, and an automated CI guard against unsafe schema drops.

---

## Architecture

```mermaid
flowchart LR
    Client["Client / RapiDoc UI"] --> Express["Express Middleware<br/>RequestID · Pino Log · Security/HSTS<br/>CORS · BodyLimit · IP RateLimit"]
    Express --> Auth["BearerAuthGuard + PrincipalRateLimitGuard<br/>Clerk RS256 JWKS/PEM or Local HS256"]
    Auth --> Idem["IdempotencyInterceptor<br/>PostgreSQL ON CONFLICT Lock"]
    Idem --> Controller["NoteController + ZodValidationPipe<br/>OpenAPI 3.1 · RFC 9457 · ETag/If-Match"]
    Controller --> Service["NoteService (Domain)<br/>Pure TypeScript · Zero Nest/HTTP/Prisma Imports"]
    Service --> Repo["NoteRepository Interface<br/>(Consumer-Owned Seam)"]
    Repo --> PrismaRepo["PrismaNoteRepository<br/>Prisma 7 + @prisma/adapter-pg"]
    Repo -.-> MemRepo["MemoryNoteRepository<br/>(Unit Tests)"]
    Controller -->|"Sync Stream (GET /export.csv)<br/>X-Internal-Secret + X-Request-Id"| GoEngine["go-engine (Optional Go Sidecar)<br/>pgx Cursor CSV · SKIP LOCKED Worker<br/>pgx.CopyFrom Bulk Importer"]
    PrismaRepo --> PG[("PostgreSQL 16+<br/>Advisory-Locked Prisma Migrations<br/>+ note_import_jobs Outbox")]
    GoEngine --> PG
```

---

## Hybrid NestJS (TypeScript) + Go Engine Reference Pattern

C3 TS ships a complete, scaffold-ready **TypeScript control plane + Go data plane** blueprint inside [`apps/go-engine/`](apps/go-engine/) so future projects can offload CPU/memory-heavy or high-throughput workloads to Go while keeping all auth, OpenAPI 3.1, rate limiting, and CRUD velocity in NestJS:

| Pattern                          | Endpoint                                                               | How it Works                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Sync Streaming RPC**           | `GET /api/v1/notes/export.csv`                                         | NestJS enforces `BearerAuthGuard` & `PrincipalRateLimitGuard`, then streams RFC 4180 CSV directly from `go-engine` (`pgx` cursor → `encoding/csv`, O(1) RAM) with `X-Internal-Secret`, `X-Request-Id` correlation, and end-to-end `AbortSignal` cancellation (`X-Export-Engine: go`). Automatically falls back to `InProcessNoteExporter` (`X-Export-Engine: ts`) when `GO_ENGINE_URL` is unset. |
| **Async Postgres Outbox Worker** | `POST /api/v1/notes/imports` (`202`) & `GET /api/v1/notes/imports/:id` | NestJS validates and inserts a job into `note_import_jobs` (protected by `Idempotency-Key`, no Redis required) and nudges `POST /internal/imports/wake` (Serverless-friendly wake-up). Go worker goroutines claim jobs with `FOR UPDATE SKIP LOCKED`, bulk-copy rows atomically via `pgx.CopyFrom`, and recover stale jobs on crash.                                                             |
| **Single Migration Owner**       | `apps/api/prisma/migrations/`                                          | Prisma remains the sole owner of DDL (`00006_add_note_import_jobs`); `go-engine` reads/writes the exact schema via `pgx/v5`.                                                                                                                                                                                                                                                                     |

---

## IETF RFC & Open Standards Compliance (1:1 Parity with C3)

Every API convention maps directly to an official specification rather than ad-hoc custom formats:

| Capability                 | Standard / Specification                                                           | Implementation in C3 TS API                                                                                                                                                                                                                                                                |
| -------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Error Responses**        | **RFC 9457** (`application/problem+json`)                                          | Global `ProblemDetailsFilter` + `sendProblemResponse` (masks internal `500` causes, honors `HEAD`)                                                                                                                                                                                         |
| **API Schema & Docs**      | **OpenAPI 3.1.0**                                                                  | Zod schemas (`nestjs-zod` DTOs) drive validation, OpenAPI 3.1 (`/openapi.json`, `/openapi.yaml`), & **RapiDoc UI** (`1-click TRY` + `persist-auth`) at `/docs`                                                                                                                             |
| **Authentication**         | **RFC 7519** (JWT) + **RFC 6750** (`Bearer` + `WWW-Authenticate`) + **RS256 JWKS** | Pluggable `AuthVerifier` seam: [**Clerk**](https://clerk.com) (`ClerkVerifier` with 1h cached + singleflight-coalesced + rate-limited JWKS / static PEM & compact base64 SPKI + `azp` & `sid` checks) for production, plus local HS256 (`LocalTokenManager` via `jose`) for zero-setup dev |
| **Idempotency**            | **`draft-ietf-httpapi-idempotency-key-header`** + **RFC 9651**                     | PostgreSQL-backed `Idempotency-Key` (`PrismaIdempotencyStore` `ON CONFLICT DO NOTHING`, `409` in-flight, `422` payload mismatch, `413` oversized streaming body, `Idempotency-Replayed: true`, replays `ETag`/`Location`/`Link`)                                                           |
| **Optimistic Concurrency** | **RFC 9110** (`ETag` + `If-Match` → `412`) + **RFC 6585** (`428`)                  | Strong `ETag` on `GET`/`POST`/`PATCH` (`Location` on `201`), atomic partial `COALESCE` + owner-scoped `ANY` / `*` Prisma update (`409` on fallback body `version` mismatch, rejects weak `W/"..."`)                                                                                        |
| **Pagination**             | **Google AIP-158** / Stripe Keyset + **RFC 8288** (`Link`)                         | Generic `CursorPage<T>` & `OffsetPage<T>` with `O(1)` `(owner_id, created_at, id)` index seek + `Link: <...>; rel="next"` (cursors are byte-for-byte compatible with Go C3!)                                                                                                               |
| **Rate Limiting**          | **RFC 6585 §4** (`429`) + **RFC 9110 §10.2.3** (`Retry-After`)                     | Edge IP ceiling (4× NAT), strict `/api/v1/auth/token` IP limiter (proxy-aware CGNAT `100.64.0.0/10` rightmost XFF via `TRUST_PROXY_HEADERS`), + post-auth verified JWT `PrincipalRateLimitGuard`                                                                                           |
| **Schema Evolution**       | Expand–Contract (**Deprecate-before-Drop**)                                        | `pg_advisory_lock` startup migrator (`_prisma_migrations`-compatible) + `@@ignore` deprecated Prisma models + automated `migration-guard.ts` CI gate                                                                                                                                       |

---

## Technology Stack

| Layer                           | Library / Tool                                                                                                                                                                                    | Responsibility                                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Runtime & Framework**         | [**Bun 1.4+**](https://bun.sh/) + [**NestJS 11**](https://nestjs.com/) (Express 5)                                                                                                                | Fast TS runtime, DI modules, guards, interceptors, middleware, graceful shutdown                                                                                                 |
| **OpenAPI & Validation**        | [`zod`](https://zod.dev/) + [`nestjs-zod`](https://github.com/BenLorantfy/nestjs-zod) + [`@nestjs/swagger`](https://docs.nestjs.com/openapi/introduction) + [**RapiDoc**](https://rapidocweb.com) | Single-source-of-truth DTO validation (`422` RFC 9457), OpenAPI 3.1.0 JSON/YAML, RapiDoc 1-click UI (`/docs`) with persistent Bearer auth                                        |
| **Auth**                        | [`jose`](https://github.com/panva/jose)                                                                                                                                                           | Managed Clerk RS256 session JWTs (JWKS coalescing/rate-limiting + static PEM) & local dev HS256 JWTs behind `AuthVerifier`                                                       |
| **PostgreSQL & ORM**            | [**Prisma 7**](https://www.prisma.io/) + [`@prisma/adapter-pg`](https://www.prisma.io/docs/orm/overview/databases/postgresql) + [`pg`](https://node-postgres.com/)                                | Type-safe Prisma Client, `pg.Pool` tuning, composite keyset & atomic `COALESCE` optimistic queries                                                                               |
| **Migrations**                  | `apps/api/src/platform/database/migrator.ts` (`_prisma_migrations` + `prisma migrate deploy` verified) + `migration-guard.ts`                                                                     | Startup auto-migrations over `pg.Pool` under Postgres session advisory lock `72707369` (verified compatible with `bunx prisma migrate deploy`) + CI Safe-Drop policy enforcement |
| **Logging & Config**            | [`pino`](https://getpino.io/) + `zod` env parser                                                                                                                                                  | Structured JSON/pretty logging; typed env config with Go-style durations (`10s`, `24h`) & production `JWT_SECRET` guard                                                          |
| **Web app**                     | [**TanStack Start**](https://tanstack.com/start) + Query, React 19 with React Compiler, Tailwind 4, shadcn/ui                                                                                     | Server-rendered Notes, typed end to end by the generated API contract                                                                                                            |
| **Monorepo, Testing & Linting** | [**Nx 24**](https://nx.dev) (local cache, `nx affected`), `bun test`, `go test -race`, [**Oxc**](https://oxc.rs/) (oxlint, oxfmt), TypeScript 6 strict                                            | Fast unit & real PostgreSQL 16 integration tests, zero-`any` linting & formatting                                                                                                |
| **Docs Frontend**               | [**Astro Starlight**](https://starlight.astro.build/) + `starlight-theme-vintage`                                                                                                                 | 6-phase interactive learning guide, engineering playbooks, Pagefind search, View Transitions                                                                                     |

---

## Project Layout

An [Nx 24](https://nx.dev) monorepo on Bun workspaces. Applications live under `apps/` and shared libraries under `libs/`. Every project is tagged by scope (`scope:api`, `scope:web`, `scope:shared`) and type (`type:app`, `type:feature`, `type:data-access`, `type:ui`, `type:util`), and gets its targets inferred: from `package.json` scripts for TypeScript projects and from `go.mod` (via [`@nx-go/nx-go`](https://github.com/nx-go/nx-go)) for Go. Caching is local only (no Nx Cloud).

| Project             | Path                     | Tags                               | Main targets                                                                                                                          |
| ------------------- | ------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `api`               | `apps/api`               | `scope:api`, `type:app`            | `dev`, `start`, `build`, `test`, `typecheck`, `lint`, `prisma:generate`, `prisma:validate`, `openapi`, `prove:parity`, `docker-build` |
| `web`               | `apps/web`               | `scope:web`, `type:app`            | `dev`, `build`, `build:vercel`, `start`, `test`, `typecheck`, `lint`, `lint:eslint`, `generate:routes`, `docker-build`                |
| `web-e2e`           | `apps/web-e2e`           | `scope:web`, `type:app`            | `e2e`, `e2e:compose`, `typecheck`, `lint`, `lint:eslint`                                                                              |
| `web-feature-notes` | `libs/web-feature-notes` | `scope:web`, `type:feature`        | `test`, `typecheck`, `lint`, `lint:eslint`                                                                                            |
| `web-data-access`   | `libs/web-data-access`   | `scope:web`, `type:data-access`    | `test`, `typecheck`, `lint`, `lint:eslint`                                                                                            |
| `web-ui`            | `libs/web-ui`            | `scope:web`, `type:ui`             | `typecheck`, `lint`, `lint:eslint`                                                                                                    |
| `web-util`          | `libs/web-util`          | `scope:web`, `type:util`           | `test`, `typecheck`, `lint`, `lint:eslint`                                                                                            |
| `go-engine`         | `apps/go-engine`         | `scope:api`, `type:app`            | `build`, `serve`, `test` (race), `lint` (`go vet`), `tidy`, `docker-build`                                                            |
| `api-contract`      | `libs/api-contract`      | `scope:shared`, `type:data-access` | `generate`, `generate:check`, `test`, `typecheck`                                                                                     |
| `oxc`               | `tools/oxc`              | `scope:shared`, `type:util`        | `lint`, `typecheck`, `test`                                                                                                           |
| `rules`             | `tools/rules`            | `scope:shared`, `type:util`        | `check`, `lint`, `typecheck`, `test`                                                                                                  |
| `docs`              | `apps/docs`              | `scope:shared`, `type:app`         | `dev`, `build`, `preview`, `docker-build`                                                                                             |

```text
c3-ts/
├── nx.json                                   # Nx: plugins, target defaults, local cache only
├── package.json / bun.lock / bunfig.toml     # Bun workspaces (apps/*, libs/*), one lockfile, hoisted node_modules
├── go.work                                   # Go workspace (used by @nx-go/nx-go to infer the Go project)
├── tsconfig.json                             # API compiler options (Bun and Vercel read it from the repo root)
├── tsconfig.base.json                        # Strict TypeScript checks every project extends
├── .oxlintrc.jsonc, .oxfmtrc.jsonc           # Linting and formatting (see tools/oxc/README.md)
├── lefthook.yml, .commitlintrc.json          # Git hooks and commit message rules
├── mise.toml                                 # Bun, Node and Go versions
├── api/index.ts                              # Vercel serverless entrypoint (re-exports apps/api/src/serverless.ts)
├── docs/rules/                               # Every convention, one file per topic, with its enforcer (rendered by apps/docs)
├── tools/rules/                              # CI gate: every rule names an enforcer that exists
├── tools/oxc/                                # Local oxlint rules and tests of the lint and format configs
├── renovate.json                             # Weekly grouped dependency updates
├── vercel.json / .vercelignore               # Vercel deployment of the API (project root = repo root)
├── docker-compose.yml                        # Local PostgreSQL 16 and MinIO; the whole stack with `make stack`
├── .github/workflows/ci.yml                  # CI: nx affected lint/typecheck/test/build + Docker images
├── libs/api-contract/                        # Web client generated from the API's OpenAPI document (types, SDK, Zod, TanStack Query)
├── libs/web-*/                               # Web app libraries: features, UI, data access, shared setup
└── apps/
    ├── api/                                  # NestJS API (Bun + Prisma 7)
    │   ├── Dockerfile                        # Build from the repo root: docker build -f apps/api/Dockerfile .
    │   ├── prisma.config.ts
    │   ├── prisma/                           # schema.prisma, DEPRECATED.md, migrations/ (single DDL owner)
    │   ├── scripts/prove-parity.ts           # Live differential parity suite: Go C3 vs NestJS C3 (C3 Core API)
    │   └── src/
    │       ├── main.ts                       # Composition Root ONLY (zero business logic or SQL)
    │       ├── serverless.ts                 # Vercel request handler (shares app-bootstrap.ts with main.ts)
    │       ├── config/                       # Zod-validated typed env config + PaaS PORT + prod guards
    │       ├── platform/                     # auth, database, httpserver, idempotency, logger, pagination
    │       └── modules/note/                 # Vertical slice: domain/ (no framework imports), infrastructure/, presentation/
    ├── web/                                  # TanStack Start web app: routes, environment, sign-in, error pages
    │   ├── Dockerfile                        # Build from the repo root: docker build -f apps/web/Dockerfile .
    │   └── vercel.json                       # Vercel deployment of the web app (project root = apps/web)
    ├── web-e2e/                              # Playwright tests of the web app against the real API
    ├── go-engine/                            # Optional Go companion engine (~15MB distroless binary)
    │   ├── Dockerfile                        # Build context is apps/go-engine
    │   ├── project.json                      # Nx tags and target options (race tests, go vet, static build)
    │   ├── cmd/engine/main.go
    │   └── internal/                         # config, exporter, importer (SKIP LOCKED + CopyFrom), server
    └── docs/                                 # Astro Starlight docs site
        ├── Dockerfile                        # Build from the repo root: docker build -f apps/docs/Dockerfile .
        ├── Caddyfile
        └── src/content/docs/                 # 6 Learning Phases + Engineering Guides
```

---

## Safe Schema Removal (Zero-Downtime Migrations)

C3 TS enforces the exact same **two-phase Expand–Contract (Deprecate-before-Drop)** workflow:

1. **Release N (Deprecate, don't drop):** Remove TypeScript/Prisma queries referencing the table/column, mark the Prisma model `@@ignore`, annotate it with `COMMENT ON TABLE/COLUMN` in a forward migration, and record it in [`apps/api/prisma/DEPRECATED.md`](apps/api/prisma/DEPRECATED.md).
2. **Release N+1 (Drop safely):** Once all environments run Release N cleanly, add a cleanup migration referencing the earlier deprecation version:
   ```sql
   -- safe-drop: deprecated-in=00002 confirmed-unused-in-all-envs
   ALTER TABLE notes DROP COLUMN IF EXISTS legacy_field;
   ```
3. **Automated CI Gate:** `apps/api/src/platform/database/migration-guard.ts` runs inside `nx test api` and `.github/workflows/ci.yml`, automatically blocking any unapproved `DROP TABLE`, `DROP COLUMN`, or PostgreSQL shorthand `ALTER TABLE ... DROP <col>`.

---

## Quick Start

### 1. Run Locally (API + PostgreSQL + Interactive Docs)

```bash
cp .env.example .env       # Nx loads the root .env into every task
mise install               # Bun, Node and Go at the pinned versions (https://mise.jdx.dev)
bun install                # One install for every project; also installs the git hooks
bunx nx run api:prisma:generate
make up                    # Starts PostgreSQL 16 and MinIO (or `make db-tools` for Adminer on :8081)
bunx nx run api:dev        # Runs advisory-locked migrations, serves API + RapiDoc at http://localhost:8080/docs
```

Run the web app against that API, signed in as a development Owner:

```bash
cp apps/web/.env.example apps/web/.env
bunx nx run web:dev
```

Or run everything in Docker, without Bun, Node or Go on your machine:

```bash
make stack                 # API, web app, Go engine, PostgreSQL and MinIO; web app at http://localhost:3000
make down                  # Stops it and keeps the data
```

Launch the interactive **Astro Starlight** learning docs locally:

```bash
bunx nx run docs:dev       # Serves interactive docs at http://localhost:4321
```

Useful Nx commands:

```bash
bunx nx show projects                  # api, go-engine, docs, api-contract, oxc
bunx nx show project api               # Every inferred target of a project
bunx nx graph                          # Project graph in the browser
bunx nx run go-engine:serve            # Go engine (make go-run)
```

### 2. Try the API in 30 Seconds

```bash
BASE="http://localhost:8080"

# 1. Issue local dev JWT (when AUTH_PROVIDER=local, AUTH_DEMO_ENABLED=true)
TOKEN=$(curl -fsS -X POST "$BASE/api/v1/auth/token" \
  -H "Content-Type: application/json" \
  -d '{"username":"demo","password":"demo1234"}' | jq -r .access_token)

# 2. Idempotent POST (retry with same key replays exact response + Idempotency-Replayed: true)
curl -i -X POST "$BASE/api/v1/notes" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" \
  -d '{"title":"Master NestJS SoC","body":"Clean seams over framework lock-in."}'

# 3. Optimistic Concurrency Update (RFC 9110 If-Match -> 200 + ETag: "2"; stale ETag -> 412)
curl -i -X PATCH "$BASE/api/v1/notes/<NOTE_ID>" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H 'If-Match: "1"' \
  -d '{"title":"Master NestJS SoC (v2)","body":"Updated safely with If-Match."}'

# 4. Cursor Pagination (RFC 8288 Link header + opaque next_cursor)
curl -i "$BASE/api/v1/notes?limit=10" \
  -H "Authorization: Bearer $TOKEN"

# 5. Hybrid Go Engine — Sync CSV Stream & Async Bulk Import (optional)
# Start Go engine in a second terminal (`bunx nx run go-engine:serve`) and set GO_ENGINE_URL=http://localhost:8081
curl -i "$BASE/api/v1/notes/export.csv" -H "Authorization: Bearer $TOKEN"
curl -i -X POST "$BASE/api/v1/notes/imports" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 4c297434-03aa-4479-9e08-35b9d50112e7" \
  -d '{"items":[{"title":"Imported 1","body":"via pgx.CopyFrom"},{"title":"Imported 2","body":"atomic"}]}'
```

---

## Quality Gates, Tests & 1:1 Parity Proof

```bash
# Run all CI checks locally (oxfmt format, Prisma validate, then lint, typecheck, test, build of every project)
make ci

# Check that every rule in docs/rules names a lint rule, test or CI step that exists
bunx nx run rules:check

# What CI runs: only projects affected since main
bunx nx affected -t lint lint:eslint typecheck test build budget:check

# Include real PostgreSQL 16 integration tests (API and Go engine)
TEST_DATABASE_URL="postgres://postgres:postgres@localhost:5432/c3?sslmode=disable" bunx nx run-many -t test

# Web app end to end: the built app, the real API and an empty database on free ports
TEST_DATABASE_URL="postgres://postgres:postgres@localhost:5432/c3?sslmode=disable" bunx nx run web-e2e:e2e

# The same tests against the images of docker-compose.yml. Needs only Docker
bunx nx run web-e2e:e2e:compose

# Build the Docker images
bunx nx run-many -t docker-build

# Regenerate the web's API contract after changing an endpoint or DTO (CI fails when it is out of date)
bunx nx run api-contract:generate

# Run live differential 1:1 parity suite for the operations tagged "C3 Core API" against the original Go C3 server (checked out next to this repo)
bunx nx run api:prove:parity
```
