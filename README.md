<div align="center">

# C3 Agent HQ

**An interactive Pixel Top-Down Multi-Agent Studio with `@mention` Agent Handoffs, parallel ephemeral Sub-Agents, first-class `SKILL.md` Skills, three-tier real Connectors (C3 Workspace, Streamable HTTP MCP, SSRF-safe Webhooks), and idempotent Human-in-the-Loop Tool Approvals — built cleanly as a C3 TS Extension on NestJS (Bun + Prisma 7), TanStack Start (React 19), PostgreSQL 16, and Go.**

[![Runtime](https://img.shields.io/badge/Bun-1.4+-FBF0DF?logo=bun&logoColor=black)](https://bun.sh/)
[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![TanStack Start](https://img.shields.io/badge/TanStack_Start-React_19-00B4D8?logo=react&logoColor=white)](https://tanstack.com/start)
[![MCP SDK](https://img.shields.io/badge/MCP-Streamable_HTTP-6366F1)](https://modelcontextprotocol.io/)
[![Prisma 7](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16+-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1.0-6BA539?logo=openapiinitiative&logoColor=white)](http://localhost:8080/openapi.json)

<br />

<img src="docs/images/pixel-agent-hq-office.png" alt="C3 Agent HQ interactive Pixel Top-Down Office with live SSE handoffs and amber HITL Tool Approval alert" width="100%" />

</div>

---

## Screenshots

|                                Multi-Agent Handoffs & HITL Tool Approval                                |                                 Parallel Sub-Agents & Live Trace (Dark Mode)                                  |
| :-----------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------: |
| ![Multi-Agent Handoffs and HITL Tool Approval card in Mission Chat](docs/images/hitl-tool-approval.png) | ![Parallel Sub-Agent Architecture Audit and Live Trace in dark mode](docs/images/parallel-subagents-dark.png) |

|                                       First-Class `SKILL.md` Skill Shelf & Agent Equipping                                        |
| :-------------------------------------------------------------------------------------------------------------------------------: |
| ![SKILL.md Skill Shelf with frontmatter, allowed tools, and persistent Agent equipping](docs/images/skills-connectors-drawer.png) |

---

## Why C3 Agent HQ

**C3 Agent HQ** turns a production-hardened Nx monorepo (C3 TS Notes + Attachments + Go data-plane sidecar) into a live multi-agent orchestration studio at `/agents` while keeping the **C3 Core API** wire contract and core PostgreSQL tables strictly untouched ([ADR 0007](docs/adr/0007-core-api-and-extensions.md), [ADR 0012](docs/adr/0012-agent-hq-architecture.md)).

### Showcase Highlights

- **Pixel Top-Down Agent HQ (`/agents`)**: Lightweight, lazy-loaded HTML5 Canvas 2D top-down pixel office (zero PixiJS/Phaser bloat, strict nonce CSP, stays within C3 TS's gzipped route bundle budgets) with crisp integer-scaled sprites, A* pathfinding, live SSE state transitions, animated Connector data packets, hybrid click / WASD Director navigation, and a WCAG 2.2 AA keyboard + screen-reader HUD in light and dark modes.
- **Multi-Agent Orchestration & `@mention` Agent Handoffs**: Four auto-seeded specialist Agents (`@lead`, `@researcher`, `@builder`, `@reviewer`) plus self-service custom Agent hiring (unique `@handle`, visual pixel avatar selector, equipped Skills, allowed Connectors). Supports Owner-to-Agent and Agent-to-Agent handoffs bounded by deterministic **max hop depth**, **max steps**, **ping-pong cycle detection**, and cooperative **live cancellation**.
- **Parallel Ephemeral Sub-Agents**: Agents dynamically fan out up to 3 parallel isolated Sub-Agents at HQ Hot-Desks (rendered simultaneously in the Pixel HQ Canvas and collapsible Sub-Agent Tree in the Live Trace Inspector) before rolling their findings into a unified parent synthesis.
- **First-Class `SKILL.md` Skill Registry**: Structured YAML frontmatter + Markdown instruction bundles (`deep-research`, `architecture-review`, `note-synthesizer`, `incident-triage`, plus custom Owner Skills) with live validation, persistent Agent equipping, `/skill-handle` chat autocomplete & invocation, and runtime tool/connector scoping.
- **Three-Tier Real Connectors**:
  1. **Tier 1 — C3 Workspace (`c3-workspace`)**: Direct Owner-scoped access to real PostgreSQL C3 Notes and Attachments (`notes_list`, `notes_get`, `notes_search`, `notes_create`, `notes_update`, `attachments_list`), emitting live Note Events to `/notes`.
  2. **Tier 2 — Streamable HTTP MCP (`@modelcontextprotocol/sdk`)**: Real MCP client connecting to external MCP servers plus a built-in zero-setup loopback `ops-mcp` server (`service_health_check`, `inspect_incident_logs`, `list_deployment_metrics`, `trigger_cache_flush`).
  3. **Tier 3 — SSRF-Safe HTTP Webhooks**: DNS/IP SSRF validation on both the initial URL and every redirect hop, 64 KB response cap, AES-256-GCM write-only encrypted headers, plus a built-in loopback `incident-webhook` station for instant offline demos.
- **Idempotent HITL Tool Approvals**: Per-Connector approval policies (`auto` vs `require_approval`) pause mutating or external tool calls mid-run, illuminate amber `! Approval` alerts on the corresponding Connector Station, and require an `Idempotency-Key` header on `POST /api/v1/tool-approvals/:id/{approve,reject}` before resuming the Agent Run live over SSE.
- **Dual Provider Seam & AES-256-GCM BYOK Vault**: Works out of the box with zero API keys via deterministic `AI_PROVIDER=mock`, or switches live in the UI (no API restart!) to any **OpenAI-compatible** endpoint (OpenAI, OpenRouter, Ollama) via Vercel AI SDK (`ai`, `@ai-sdk/openai-compatible`). All BYOK API keys and Connector auth headers are encrypted at rest with Owner-AAD-bound AES-256-GCM and never returned in plaintext.
- **Full-Stack Production Engineering**: End-to-end typed OpenAPI 3.1 → `@c3/api-contract` SDK/Zod/React Query/MSW codegen, strict vertical-slice layer enforcement (`oxlint`), bilingual English & Vietnamese i18n (`en` / `vi`), zero-downtime forward-only Prisma migrations guarded by CI, and Playwright E2E + WCAG 2.2 AA proofs against a real PostgreSQL 16 database.

---

## Architecture

```mermaid
flowchart LR
    subgraph Web["TanStack Start Web App (React 19 · Nonce CSP · en / vi)"]
        HQ["/agents Pixel Top-Down HQ Canvas<br/>A* Pathfinding · Director Controls · Accessible HUD"]
        Chat["Mission Chat + Live Trace<br/>@agent & /skill Autocomplete · Sub-Agent Tree · HITL Cards"]
        Config["HQ Config Drawers<br/>Hire Agents · SKILL.md Shelf · Connectors · BYOK Vault"]
        NotesUI["/notes C3 Core Workspace<br/>Notes · Attachments · Offline Sync · Live Note Events"]
    end

    subgraph API["NestJS 11 API on Bun (Strict Vertical Slices · OpenAPI 3.1 · RFC 9457)"]
        Auth["BearerAuthGuard + PrincipalRateLimit + Idempotency-Key"]
        Orch["AgentOrchestrationService (Domain)<br/>Handoffs · Parallel Sub-Agents · Guardrails · Cancel"]
        SSE["GET /api/v1/agent-runs/:runId/events<br/>Real-Time SSE Stream + Reconnect Hydration"]
        Skills["SKILL.md Registry & Tool Scope Enforcer"]
        LLM["LlmProviderPort<br/>MockLlmProvider | Vercel AI SDK (OpenAI-Compatible)"]
        Vault["SecretVault (AES-256-GCM + Owner AAD)"]
    end

    subgraph Connectors["Three-Tier Real Connector Runtime"]
        C3Conn["Tier 1: C3 Workspace<br/>NoteService & AttachmentService"]
        McpConn["Tier 2: MCP Client (@modelcontextprotocol/sdk)<br/>Built-in Loopback ops-mcp + External MCP"]
        HookConn["Tier 3: SSRF-Safe HTTP Webhook<br/>Built-in Loopback incident-webhook + Custom Hooks"]
    end

    subgraph Data["Data & Data-Plane Sidecar"]
        PG[("PostgreSQL 16<br/>Core Tables: notes, idempotency_keys<br/>Extension Tables: agents, skills, connectors,<br/>agent_threads, agent_runs, sub_agent_spans, tool_approvals")]
        Go["go-engine (Optional Go Sidecar)<br/>pgx CSV Stream · SKIP LOCKED Bulk Importer"]
    end

    HQ <-->|"SSE Events & Actions"| SSE
    Chat <-->|"Generated @c3/api-contract"| Auth
    Config <--> Auth
    NotesUI <--> Auth
    Auth --> Orch
    Orch --> SSE
    Orch --> Skills
    Orch --> LLM
    Orch --> Connectors
    Config --> Vault
    LLM --> Vault
    HookConn --> Vault
    Orch --> PG
    C3Conn --> PG
    Go --> PG
```

---

## 2-Minute Interview Demo Walkthrough

Open `http://localhost:3000/agents` (sign in with the default local dev credentials `demo` / `demo1234`). All three scenarios run cleanly in **both** zero-key `mock` mode and live `openai-compatible` LLM mode:

1. **Scenario 1 — Multi-Agent Research & Note Synthesis** _(click **Run Multi-Agent Research & Note Synthesis**)_:
   - `@lead` delegates via `@mention` Agent Handoff to `@researcher` (watch them huddle at the Meeting Table on the Pixel HQ Floor).
   - `@researcher` calls the Tier 1 C3 Workspace Connector (`notes_list`) automatically to read your real PostgreSQL C3 Notes, then hands off findings to `@reviewer`.
   - `@reviewer` audits the findings and invokes `notes_create`, pausing mid-run at the **C3 Notes Archive** station with a pulsing amber `! Approval` alert and Approve/Reject card.
   - Click **Approve & run** (sent with an `Idempotency-Key`), watch the run resume to completion, then click **Notes** in the header to see the real synthesized **"Agent HQ Architecture Synthesis"** Note persisted in PostgreSQL!
2. **Scenario 2 — Parallel Sub-Agent Architecture Audit** _(click **Run Parallel Sub-Agent Architecture Audit**)_:
   - `@lead` activates `/architecture-review` (visible in the Active Skills badge) and spawns **3 parallel ephemeral Sub-Agents** (`Security & Isolation Worker`, `Contract & SSE Resilience Worker`, `Runtime & Budget Worker`) simultaneously at the HQ Hot-Desks.
   - Expand any Sub-Agent span in the **Live Trace & Sub-Agent Tree** to inspect its isolated task and rolled-up output before `@lead` consolidates the final report.
3. **Scenario 3 — Live MCP + Webhook Incident Triage** _(click **Run Live MCP + Webhook Incident Triage**)_:
   - `@lead` activates `/incident-triage` and hands off to `@builder`.
   - `@builder` executes `service_health_check` over the real `@modelcontextprotocol/sdk` Streamable HTTP transport against the built-in loopback `ops-mcp` server, then attempts to dispatch `webhook_incident_webhook`.
   - The run pauses at the **Webhook Terminal** station for Owner HITL approval; click **Approve & run** (dispatches cleanly to the built-in loopback receiver) or **Reject** (cleanly declines without dispatch and completes the run).
4. **Live Self-Service HQ Config (Zero Restart)**:
   - Click **New Agent** to hire a custom specialist with a visual Pixel Avatar palette, equipped Skills checkboxes, and allowed Connectors checkboxes.
   - Click **Manage Skills** to author or edit raw `SKILL.md` frontmatter + Markdown with live validation and equip it onto any Agent.
   - Click **Test connection** on **Ops MCP Server** or **Incident Webhook** to probe live tool discovery, or toggle `Require approval` / `Auto approve` policies.
   - Click **HQ Settings** to switch between `Mock provider` and a live `OpenAI-compatible` endpoint + write-only encrypted BYOK API key — effective immediately on the next Agent Run.

---

## Quick Start

### Option A — Zero-Key Instant Demo (`AI_PROVIDER=mock`, Default)

```bash
# 1. Configure environment & install dependencies
cp .env.example .env
cp apps/web/.env.example apps/web/.env
mise install                       # Bun 1.4+, Node 24+, Go 1.27+ (optional if already installed)
bun install --frozen-lockfile
bunx nx run api:prisma:generate

# 2. Start PostgreSQL 16 and MinIO
make up

# 3. Start the NestJS API (runs advisory-locked migrations + serves /docs on :8080)
bunx nx run api:dev

# 4. In a second terminal, start the TanStack Start web app on http://localhost:3000
bunx nx run web:dev
```

Visit **`http://localhost:3000/agents`** (or **`http://localhost:3000/vi/agents`** for Vietnamese) and click any of the 3 Interview Demo Scenarios!

### Option B — Live LLM Mode (OpenAI / OpenRouter / Ollama)

You can switch to a live model **either in the UI** (_HQ Settings → Provider: OpenAI-compatible → Base URL, Model, BYOK API Key → Save_, encrypted with AES-256-GCM and applied immediately with zero restart) **or via `.env`**:

```bash
# OpenAI
AI_PROVIDER=openai_compatible
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4o-mini
AI_API_KEY=sk-...

# OpenRouter
# AI_PROVIDER=openai_compatible
# AI_BASE_URL=https://openrouter.ai/api/v1
# AI_MODEL=anthropic/claude-sonnet-4
# AI_API_KEY=sk-or-...

# Local Ollama (no API key needed)
# AI_PROVIDER=openai_compatible
# AI_BASE_URL=http://localhost:11434/v1
# AI_MODEL=qwen2.5:14b
# AI_API_KEY=
```

### Option C — Full Docker Compose Stack

```bash
make stack   # API (:8080), Web App (:3000), Go Engine (:8082), PostgreSQL 16, MinIO
make down    # Stop containers while preserving volumes
```

---

## Monorepo Layout

| Project                   | Path                           | Tags                               | Purpose                                                                                                                |
| ------------------------- | ------------------------------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `api`                     | `apps/api`                     | `scope:api`, `type:app`            | NestJS 11 API (Bun + Prisma 7): C3 Core Notes/Attachments + Agent HQ Orchestrator, Skills, MCP/Webhook Connectors, SSE |
| `web`                     | `apps/web`                     | `scope:web`, `type:app`            | TanStack Start SSR web app (`/notes`, `/agents`, `/vi/*`) with nonce CSP & route bundle budgets                        |
| `web-feature-agents`      | `libs/web-feature-agents`      | `scope:web`, `type:feature`        | Pixel Top-Down Agent HQ Canvas, Mission Chat, Live Trace, Demo Scenarios, `SKILL.md` Drawer, Connectors & HITL cards   |
| `web-feature-notes`       | `libs/web-feature-notes`       | `scope:web`, `type:feature`        | C3 Core Notes CRUD, offline IndexedDB drafts, Edit Conflict recovery, live Note Events                                 |
| `web-feature-attachments` | `libs/web-feature-attachments` | `scope:web`, `type:feature`        | Presigned S3/MinIO Attachment uploads and expiring private download links                                              |
| `api-contract`            | `libs/api-contract`            | `scope:shared`, `type:data-access` | Generated OpenAPI 3.1 SDK, Zod schemas, TanStack Query hooks, and typed MSW handlers                                   |
| `web-i18n`                | `libs/web-i18n`                | `scope:web`, `type:util`           | Paraglide JS bilingual messages (`en` + `vi`) with automated Vietnamese glossary checks                                |
| `web-ui`                  | `libs/web-ui`                  | `scope:web`, `type:ui`             | Design system primitives with Storybook & automated light/dark WCAG 2.2 AA tests                                       |
| `web-e2e`                 | `apps/web-e2e`                 | `scope:web`, `type:app`            | Playwright E2E suite against built web app, real API, Go engine, and fresh PostgreSQL 16 DB                            |
| `go-engine`               | `apps/go-engine`               | `scope:api`, `type:app`            | Optional Go sidecar for streaming `pgx` CSV export and `SKIP LOCKED` bulk Note import                                  |
| `oxc` / `rules`           | `tools/oxc`, `tools/rules`     | `scope:shared`, `type:util`        | Custom `oxlint` architecture/i18n/contract enforcers and `docs/rules/` CI verifier                                     |
| `docs`                    | `apps/docs`                    | `scope:shared`, `type:app`         | Astro Starlight documentation site                                                                                     |

---

## Verification & Quality Gates

Every change in this repository is verified by automated format, rule, migration-guard, contract, unit, PostgreSQL integration, bundle-budget, accessibility, and Playwright E2E gates:

```bash
# 1. Format all files (oxfmt)
bun run fmt

# 2. Verify every rule in docs/rules/ has a live, non-skipped enforcer
bunx nx run rules:check

# 3. Verify forward-only Prisma migrations obey Safe-Drop and never alter C3 Core tables
bunx nx run api:test:guard

# 4. Verify zero drift between OpenAPI 3.1 document and generated @c3/api-contract
bunx nx run api-contract:generate:check

# 5. Run full affected lint, ESLint, strict TS 6 typecheck, unit + Postgres tests, builds, and bundle budgets
TEST_DATABASE_URL="postgresql://postgres:postgres@localhost:5432/c3_test" \
  bunx nx affected -t generate:check lint lint:eslint typecheck test build budget:check

# 6. Run full Playwright E2E suite (Agent HQ 3 Demo Scenarios, HQ Config, Notes Core, CSP, WCAG 2.2 AA light/dark)
TEST_DATABASE_URL="postgresql://postgres:postgres@localhost:5432/c3_test" \
  bunx nx run web-e2e:e2e

# 7. Regenerate @c3/api-contract after modifying any API route or DTO
bunx nx run api-contract:generate
```
