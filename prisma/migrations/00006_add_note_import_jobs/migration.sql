-- Forward-only migration: Postgres Outbox table for the Hybrid NestJS + Go Engine
-- async bulk note import worker (`FOR UPDATE SKIP LOCKED` + `pgx.CopyFrom`).
--
-- Single source of truth: Prisma owns ALL schema migrations; `go-engine` reads/writes
-- this table directly via `pgx/v5` without duplicating DDL.

CREATE TABLE IF NOT EXISTS note_import_jobs (
    id             UUID        PRIMARY KEY,
    owner_id       TEXT        NOT NULL,
    status         TEXT        NOT NULL DEFAULT 'pending'
                               CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    attempt        INTEGER     NOT NULL DEFAULT 0,
    payload        JSONB       NOT NULL,
    total_items    INTEGER     NOT NULL DEFAULT 0,
    imported_count INTEGER     NOT NULL DEFAULT 0,
    error_message  TEXT        NOT NULL DEFAULT '',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at     TIMESTAMPTZ,
    completed_at   TIMESTAMPTZ,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_note_import_jobs_pending
    ON note_import_jobs (created_at, id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_note_import_jobs_processing
    ON note_import_jobs (started_at)
    WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS idx_note_import_jobs_owner_created
    ON note_import_jobs (owner_id, created_at DESC, id DESC);
