-- Forward-only migration: Agent HQ tables (C3 TS Extension — ADR 0007, ADR 0012).
-- Leaves C3 Core API tables (`notes`, `idempotency_keys`) completely untouched.

CREATE TABLE IF NOT EXISTS agent_workspace_seeds (
    owner_id  TEXT        PRIMARY KEY,
    seeded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agents (
    id           UUID        PRIMARY KEY,
    owner_id     TEXT        NOT NULL,
    handle       TEXT        NOT NULL,
    name         TEXT        NOT NULL,
    role         TEXT        NOT NULL,
    instructions TEXT        NOT NULL DEFAULT '',
    avatar_key   TEXT        NOT NULL DEFAULT 'lead',
    desk_slot    INTEGER     NOT NULL DEFAULT 0 CHECK (desk_slot >= 0),
    is_seeded    BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_agents_owner_handle UNIQUE (owner_id, handle)
);

CREATE INDEX IF NOT EXISTS idx_agents_owner_created
    ON agents (owner_id, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS skills (
    id                 UUID        PRIMARY KEY,
    owner_id           TEXT        NOT NULL,
    handle             TEXT        NOT NULL,
    name               TEXT        NOT NULL,
    description        TEXT        NOT NULL DEFAULT '',
    instructions       TEXT        NOT NULL DEFAULT '',
    allowed_connectors TEXT[]      NOT NULL DEFAULT '{}'::text[],
    allowed_tools      TEXT[]      NOT NULL DEFAULT '{}'::text[],
    is_starter         BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_skills_owner_handle UNIQUE (owner_id, handle)
);

CREATE INDEX IF NOT EXISTS idx_skills_owner_created
    ON skills (owner_id, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS agent_skills (
    agent_id UUID NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    skill_id UUID NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
    PRIMARY KEY (agent_id, skill_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_skills_skill_id
    ON agent_skills (skill_id);

CREATE TABLE IF NOT EXISTS connectors (
    id                UUID        PRIMARY KEY,
    owner_id          TEXT        NOT NULL,
    slug              TEXT        NOT NULL,
    name              TEXT        NOT NULL,
    kind              TEXT        NOT NULL
                                  CHECK (kind IN ('c3_workspace', 'mcp_http', 'http_webhook')),
    description       TEXT        NOT NULL DEFAULT '',
    config_json       JSONB       NOT NULL DEFAULT '{}'::jsonb,
    encrypted_headers TEXT,
    approval_policy   TEXT        NOT NULL DEFAULT 'require_approval'
                                  CHECK (approval_policy IN ('auto', 'require_approval')),
    enabled           BOOLEAN     NOT NULL DEFAULT TRUE,
    is_builtin        BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_connectors_owner_slug UNIQUE (owner_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_connectors_owner_created
    ON connectors (owner_id, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS agent_connectors (
    agent_id     UUID NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    connector_id UUID NOT NULL REFERENCES connectors (id) ON DELETE CASCADE,
    PRIMARY KEY (agent_id, connector_id)
);

CREATE INDEX IF NOT EXISTS idx_agent_connectors_connector_id
    ON agent_connectors (connector_id);

CREATE TABLE IF NOT EXISTS owner_llm_settings (
    owner_id          TEXT        PRIMARY KEY,
    provider          TEXT        NOT NULL DEFAULT 'mock'
                                  CHECK (provider IN ('mock', 'openai_compatible')),
    base_url          TEXT        NOT NULL DEFAULT '',
    model             TEXT        NOT NULL DEFAULT 'gpt-4o-mini',
    encrypted_api_key TEXT,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_threads (
    id         UUID        PRIMARY KEY,
    owner_id   TEXT        NOT NULL,
    title      TEXT        NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_threads_owner_updated
    ON agent_threads (owner_id, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS agent_runs (
    id                   UUID        PRIMARY KEY,
    thread_id            UUID        NOT NULL REFERENCES agent_threads (id) ON DELETE CASCADE,
    owner_id             TEXT        NOT NULL,
    root_agent_id        UUID        REFERENCES agents (id) ON DELETE SET NULL,
    status               TEXT        NOT NULL DEFAULT 'queued'
                                     CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
    active_skill_handles TEXT[]      NOT NULL DEFAULT '{}'::text[],
    max_hops             INTEGER     NOT NULL DEFAULT 6 CHECK (max_hops > 0),
    max_steps            INTEGER     NOT NULL DEFAULT 24 CHECK (max_steps > 0),
    hop_count            INTEGER     NOT NULL DEFAULT 0 CHECK (hop_count >= 0),
    step_count           INTEGER     NOT NULL DEFAULT 0 CHECK (step_count >= 0),
    error_message        TEXT        NOT NULL DEFAULT '',
    started_at           TIMESTAMPTZ,
    completed_at         TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_thread_created
    ON agent_runs (thread_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_agent_runs_owner_created
    ON agent_runs (owner_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS agent_messages (
    id              UUID        PRIMARY KEY,
    thread_id       UUID        NOT NULL REFERENCES agent_threads (id) ON DELETE CASCADE,
    run_id          UUID        REFERENCES agent_runs (id) ON DELETE SET NULL,
    owner_id        TEXT        NOT NULL,
    role            TEXT        NOT NULL CHECK (role IN ('owner', 'agent', 'system', 'tool')),
    agent_id        UUID        REFERENCES agents (id) ON DELETE SET NULL,
    target_agent_id UUID        REFERENCES agents (id) ON DELETE SET NULL,
    content         TEXT        NOT NULL DEFAULT '',
    metadata_json   JSONB       NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_messages_thread_created
    ON agent_messages (thread_id, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_agent_messages_owner_thread
    ON agent_messages (owner_id, thread_id);

CREATE TABLE IF NOT EXISTS agent_run_steps (
    id              UUID        PRIMARY KEY,
    run_id          UUID        NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
    owner_id        TEXT        NOT NULL,
    sequence        INTEGER     NOT NULL CHECK (sequence >= 0),
    step_type       TEXT        NOT NULL,
    agent_id        UUID        REFERENCES agents (id) ON DELETE SET NULL,
    target_agent_id UUID        REFERENCES agents (id) ON DELETE SET NULL,
    connector_id    UUID        REFERENCES connectors (id) ON DELETE SET NULL,
    tool_name       TEXT        NOT NULL DEFAULT '',
    input_json      JSONB       NOT NULL DEFAULT '{}'::jsonb,
    output_json     JSONB       NOT NULL DEFAULT '{}'::jsonb,
    latency_ms      INTEGER     NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
    token_count     INTEGER     NOT NULL DEFAULT 0 CHECK (token_count >= 0),
    status          TEXT        NOT NULL DEFAULT 'running',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_run_steps_run_seq
    ON agent_run_steps (run_id, sequence ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_agent_run_steps_owner_run
    ON agent_run_steps (owner_id, run_id);

CREATE TABLE IF NOT EXISTS sub_agent_spans (
    id              UUID        PRIMARY KEY,
    run_id          UUID        NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
    owner_id        TEXT        NOT NULL,
    parent_agent_id UUID        REFERENCES agents (id) ON DELETE SET NULL,
    label           TEXT        NOT NULL,
    task            TEXT        NOT NULL,
    status          TEXT        NOT NULL DEFAULT 'running'
                                CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
    result_text     TEXT        NOT NULL DEFAULT '',
    metadata_json   JSONB       NOT NULL DEFAULT '{}'::jsonb,
    started_at      TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sub_agent_spans_run_created
    ON sub_agent_spans (run_id, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_sub_agent_spans_owner_run
    ON sub_agent_spans (owner_id, run_id);

CREATE TABLE IF NOT EXISTS tool_approvals (
    id             UUID        PRIMARY KEY,
    run_id         UUID        NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
    owner_id       TEXT        NOT NULL,
    agent_id       UUID        REFERENCES agents (id) ON DELETE SET NULL,
    connector_id   UUID        REFERENCES connectors (id) ON DELETE SET NULL,
    tool_name      TEXT        NOT NULL,
    arguments_json JSONB       NOT NULL DEFAULT '{}'::jsonb,
    status         TEXT        NOT NULL DEFAULT 'pending'
                               CHECK (status IN ('pending', 'approved', 'rejected')),
    decision_note  TEXT        NOT NULL DEFAULT '',
    result_json    JSONB       NOT NULL DEFAULT '{}'::jsonb,
    decided_at     TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tool_approvals_run_created
    ON tool_approvals (run_id, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_tool_approvals_owner_status
    ON tool_approvals (owner_id, status, created_at DESC);
