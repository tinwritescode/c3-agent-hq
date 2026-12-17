<div align="center">

# C3 NestJS — Production-Grade NestJS (Bun + Prisma) Web Architecture

**1:1 remake of [C3](https://github.com/tinwritescode/C3) in NestJS on Bun with Prisma 7 — built on battle-tested libraries, full IETF HTTP standards compliance, strict vertical-slice layer separation, type-safe PostgreSQL, and zero-downtime migrations.**

[![CI](https://github.com/tinwritescode/c3-nest/actions/workflows/ci.yml/badge.svg)](https://github.com/tinwritescode/c3-nest/actions/workflows/ci.yml)
[![Runtime](https://img.shields.io/badge/Bun-1.4+-FBF0DF?logo=bun&logoColor=black)](https://bun.sh/)
[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Prisma](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1.0-6BA539?logo=openapiinitiative&logoColor=white)](http://localhost:8080/openapi.json)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16+-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)

</div>

---

## Overview

**C3 NestJS** is a 1:1 architectural and wire-protocol remake of [C3](https://github.com/tinwritescode/C3) written in **NestJS + TypeScript on Bun + Prisma 7**, designed around the same three core principles:

1. **Don't Reinvent the Wheel** — Compose battle-tested libraries (`@nestjs/core`, `@nestjs/swagger`, `nestjs-zod`, `zod`, `rapidoc`, `jose`, `prisma` + `@prisma/adapter-pg`, `pino`, `@biomejs/biome`) behind narrow, testable seams.
2. **Strict Separation of Concerns (SoC) & DRY** — Organize features as vertical slices (`src/modules/note/`) where domain models and business services (`domain/`) have **zero NestJS, Express, HTTP, JWT, or Prisma imports**, wired once in a thin Composition Root (`src/main.ts`).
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

C3 NestJS ships a complete, scaffold-ready **TypeScript control plane + Go data plane** blueprint inside [`go-engine/`](go-engine/) so future projects can offload CPU/memory-heavy or high-throughput workloads to Go while keeping all auth, OpenAPI 3.1, rate limiting, and CRUD velocity in NestJS:

| Pattern | Endpoint | How it Works |
|---|---|---|
| **Sync Streaming RPC** | `GET /api/v1/notes/export.csv` | NestJS enforces `BearerAuthGuard` & `PrincipalRateLimitGuard`, then streams RFC 4180 CSV directly from `go-engine` (`pgx` cursor → `encoding/csv`, O(1) RAM) with `X-Internal-Secret`, `X-Request-Id` correlation, and end-to-end `AbortSignal` cancellation (`X-Export-Engine: go`). Automatically falls back to `InProcessNoteExporter` (`X-Export-Engine: ts`) when `GO_ENGINE_URL` is unset. |
| **Async Postgres Outbox Worker** | `POST /api/v1/notes/imports` (`202`) & `GET /api/v1/notes/imports/:id` | NestJS validates and inserts a job into `note_import_jobs` (protected by `Idempotency-Key`, no Redis required) and nudges `POST /internal/imports/wake` (Serverless-friendly wake-up). Go worker goroutines claim jobs with `FOR UPDATE SKIP LOCKED`, bulk-copy rows atomically via `pgx.CopyFrom`, and recover stale jobs on crash. |
| **Single Migration Owner** | `prisma/migrations/` | Prisma remains the sole owner of DDL (`00006_add_note_import_jobs`); `go-engine` reads/writes the exact schema via `pgx/v5`. |

---

## IETF RFC & Open Standards Compliance (1:1 Parity with C3)

Every API convention maps directly to an official specification rather than ad-hoc custom formats:

| Capability | Standard / Specification | Implementation in C3 NestJS |
|---|---|---|
| **Error Responses** | **RFC 9457** (`application/problem+json`) | Global `ProblemDetailsFilter` + `sendProblemResponse` (masks internal `500` causes, honors `HEAD`) |
| **API Schema & Docs** | **OpenAPI 3.1.0** | Zod schemas (`nestjs-zod` DTOs) drive validation, OpenAPI 3.1 (`/openapi.json`, `/openapi.yaml`), & **RapiDoc UI** (`1-click TRY` + `persist-auth`) at `/docs` |
| **Authentication** | **RFC 7519** (JWT) + **RFC 6750** (`Bearer` + `WWW-Authenticate`) + **RS256 JWKS** | Pluggable `AuthVerifier` seam: [**Clerk**](https://clerk.com) (`ClerkVerifier` with 1h cached + singleflight-coalesced + rate-limited JWKS / static PEM & compact base64 SPKI + `azp` & `sid` checks) for production, plus local HS256 (`LocalTokenManager` via `jose`) for zero-setup dev |
| **Idempotency** | **`draft-ietf-httpapi-idempotency-key-header`** + **RFC 9651** | PostgreSQL-backed `Idempotency-Key` (`PrismaIdempotencyStore` `ON CONFLICT DO NOTHING`, `409` in-flight, `422` payload mismatch, `413` oversized streaming body, `Idempotency-Replayed: true`, replays `ETag`/`Location`/`Link`) |
| **Optimistic Concurrency** | **RFC 9110** (`ETag` + `If-Match` → `412`) + **RFC 6585** (`428`) | Strong `ETag` on `GET`/`POST`/`PATCH` (`Location` on `201`), atomic partial `COALESCE` + owner-scoped `ANY` / `*` Prisma update (`409` on fallback body `version` mismatch, rejects weak `W/"..."`) |
| **Pagination** | **Google AIP-158** / Stripe Keyset + **RFC 8288** (`Link`) | Generic `CursorPage<T>` & `OffsetPage<T>` with `O(1)` `(owner_id, created_at, id)` index seek + `Link: <...>; rel="next"` (cursors are byte-for-byte compatible with Go C3!) |
| **Rate Limiting** | **RFC 6585 §4** (`429`) + **RFC 9110 §10.2.3** (`Retry-After`) | Edge IP ceiling (4× NAT), strict `/api/v1/auth/token` IP limiter (proxy-aware CGNAT `100.64.0.0/10` rightmost XFF via `TRUST_PROXY_HEADERS`), + post-auth verified JWT `PrincipalRateLimitGuard` |
| **Schema Evolution** | Expand–Contract (**Deprecate-before-Drop**) | `pg_advisory_lock` startup migrator (`_prisma_migrations`-compatible) + `@@ignore` deprecated Prisma models + automated `migration-guard.ts` CI gate |

---

## Technology Stack

| Layer | Library / Tool | Responsibility |
|---|---|---|
| **Runtime & Framework** | [**Bun 1.4+**](https://bun.sh/) + [**NestJS 11**](https://nestjs.com/) (Express 5) | Fast TS runtime, DI modules, guards, interceptors, middleware, graceful shutdown |
| **OpenAPI & Validation** | [`zod`](https://zod.dev/) + [`nestjs-zod`](https://github.com/BenLorantfy/nestjs-zod) + [`@nestjs/swagger`](https://docs.nestjs.com/openapi/introduction) + [**RapiDoc**](https://rapidocweb.com) | Single-source-of-truth DTO validation (`422` RFC 9457), OpenAPI 3.1.0 JSON/YAML, RapiDoc 1-click UI (`/docs`) with persistent Bearer auth |
| **Auth** | [`jose`](https://github.com/panva/jose) | Managed Clerk RS256 session JWTs (JWKS coalescing/rate-limiting + static PEM) & local dev HS256 JWTs behind `AuthVerifier` |
| **PostgreSQL & ORM** | [**Prisma 7**](https://www.prisma.io/) + [`@prisma/adapter-pg`](https://www.prisma.io/docs/orm/overview/databases/postgresql) + [`pg`](https://node-postgres.com/) | Type-safe Prisma Client, `pg.Pool` tuning, composite keyset & atomic `COALESCE` optimistic queries |
| **Migrations** | `src/platform/database/migrator.ts` (`_prisma_migrations` + `prisma migrate deploy` verified) + `migration-guard.ts` | Startup auto-migrations over `pg.Pool` under Postgres session advisory lock `72707369` (verified compatible with `bunx prisma migrate deploy`) + CI Safe-Drop policy enforcement |
| **Logging & Config** | [`pino`](https://getpino.io/) + `zod` env parser | Structured JSON/pretty logging; typed env config with Go-style durations (`10s`, `24h`) & production `JWT_SECRET` guard |
| **Testing & Linting** | `bun test`, [**Biome**](https://biomejs.dev/), `tsc --noEmit` | Fast unit & real PostgreSQL 16 integration tests, zero-`any` linting & formatting |
| **Docs Frontend** | [**Astro Starlight**](https://starlight.astro.build/) + `starlight-theme-vintage` | 6-phase interactive learning guide, engineering playbooks, Pagefind search, View Transitions |

---

## Project Layout

```text
c3-nest/
├── .github/workflows/ci.yml                  # CI: Biome, tsc, Prisma validate, Safe-Drop guard, Postgres 16 tests, build, Starlight docs
├── Dockerfile                                # Multi-stage Bun minimal runtime container
├── docker-compose.yml                        # Local PostgreSQL 16 (+ optional Adminer via --profile tools)
├── biome.json                                # Formatting + zero-any linting
├── prisma.config.ts                          # Prisma 7 datasource & migrations config
├── prisma/
│   ├── schema.prisma                         # Note, IdempotencyKey + @@ignore Phase-1 deprecated tables
│   ├── DEPRECATED.md                         # Two-phase Deprecate-before-Drop registry & policy
│   └── migrations/
│       ├── 00001_create_notes/migration.sql
│       ├── 00002_add_notes_version_and_idempotency/migration.sql
│       ├── 00003_add_notes_owner_and_idempotency_headers/migration.sql
│       ├── 00004_add_users_oidc_passwordless_refresh/migration.sql
│       ├── 00005_deprecate_self_hosted_auth_tables/migration.sql
│       └── 00006_add_note_import_jobs/migration.sql
├── go-engine/                                # Optional Go companion engine (~15MB distroless binary)
│   ├── Dockerfile                            # Multi-stage Go static build -> distroless/static-debian12
│   ├── cmd/engine/main.go                    # Composition Root: HTTP internal server + SKIP LOCKED worker pool
│   └── internal/
│       ├── config/                           # Typed env config + Railway PORT + prod secret guard
│       ├── exporter/                         # GET /internal/notes/export.csv (O(1) pgx cursor -> CSV)
│       ├── importer/                         # FOR UPDATE SKIP LOCKED + pgx.CopyFrom worker + stale reaper
│       └── server/                           # Constant-time X-Internal-Secret auth + X-Request-Id slog
├── scripts/
│   └── prove-parity.ts                       # Live differential parity test suite: Go C3 vs NestJS+Bun+Prisma C3
├── src/
│   ├── main.ts                               # Composition Root ONLY (zero business logic or SQL)
│   ├── app.module.ts                         # Thin NestJS root module
│   ├── config/                               # Zod-validated typed env config + Railway PORT + prod guards
│   ├── platform/
│   │   ├── auth/                             # AuthVerifier seam (ClerkVerifier + LocalTokenManager) + @RequireBearerAuth
│   │   ├── database/                         # PrismaService (pg.Pool + PrismaPg) + advisory-locked migrator + Safe-Drop guard
│   │   ├── httpserver/                       # Express pipeline + OpenAPI 3.1 + RapiDoc + 3-tier RateLimiter + RFC 9457 filter
│   │   ├── idempotency/                      # IdempotencyInterceptor + PrismaIdempotencyStore + MemoryIdempotencyStore
│   │   ├── logger/                           # Pino structured logger factory (dev/prod)
│   │   └── pagination/                       # Generic CursorPage<T> & OffsetPage<T> + opaque base64url cursor
│   └── modules/
│       └── note/                             # Vertical Feature Slice (strict inward layer separation)
│           ├── domain/                       # Pure model, errors, NoteRepository seam + Memory repo, NoteService (zero Nest/Prisma imports)
│           ├── infrastructure/               # PrismaNoteRepository (Prisma types never leak out)
│           └── presentation/                 # Zod DTOs + thin NoteController (ETag/If-Match, Location, Link)
└── web/                                      # Independent Astro Starlight interactive docs app
    ├── Dockerfile                            # Multi-stage Bun -> Caddy 2 static container
    ├── Caddyfile                             # zstd/gzip + immutable & stale-while-revalidate Cache-Control
    └── src/content/docs/                     # 6 Learning Phases + 6 Engineering Guides
```

---

## Safe Schema Removal (Zero-Downtime Migrations)

C3 NestJS enforces the exact same **two-phase Expand–Contract (Deprecate-before-Drop)** workflow:

1. **Release N (Deprecate, don't drop):** Remove TypeScript/Prisma queries referencing the table/column, mark the Prisma model `@@ignore`, annotate it with `COMMENT ON TABLE/COLUMN` in a forward migration, and record it in [`prisma/DEPRECATED.md`](prisma/DEPRECATED.md).
2. **Release N+1 (Drop safely):** Once all environments run Release N cleanly, add a cleanup migration referencing the earlier deprecation version:
   ```sql
   -- safe-drop: deprecated-in=00002 confirmed-unused-in-all-envs
   ALTER TABLE notes DROP COLUMN IF EXISTS legacy_field;
   ```
3. **Automated CI Gate:** `src/platform/database/migration-guard.ts` runs inside `bun test` and `.github/workflows/ci.yml`, automatically blocking any unapproved `DROP TABLE`, `DROP COLUMN`, or PostgreSQL shorthand `ALTER TABLE ... DROP <col>`.

---

## Quick Start

### 1. Run Locally (API + PostgreSQL + Interactive Docs)

```bash
cp .env.example .env
bun install
bun run prisma:generate
make up            # Starts PostgreSQL 16 (or `make db-tools` for Adminer on :8081)
make run           # Connects Prisma pool, runs advisory-locked migrations, serves API + RapiDoc at http://localhost:8080/docs
```

Launch the interactive **Astro Starlight** learning docs locally:

```bash
bun install --cwd web
make docs          # Serves interactive docs at http://localhost:4321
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
# Start Go engine in a second terminal (`make go-run`) and set GO_ENGINE_URL=http://localhost:8081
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
# Run all CI checks locally (Biome, tsc, Prisma validate, tests, build, Starlight docs)
make ci

# Include real PostgreSQL 16 integration tests
TEST_DATABASE_URL="postgres://postgres:postgres@localhost:5432/c3?sslmode=disable" bun test

# Run live differential 1:1 parity suite against the original Go C3 server
bun run prove:parity
```
