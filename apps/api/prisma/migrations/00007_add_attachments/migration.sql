-- Forward-only migration: Attachments for Notes (C3 TS Extension — ADR 0007, ADR 0008, ADR 0010).
-- Leaves C3 Core API tables (`notes`, `idempotency_keys`) completely untouched.

CREATE TABLE IF NOT EXISTS attachments (
    id           UUID        PRIMARY KEY,
    note_id      UUID        NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
    owner_id     TEXT        NOT NULL,
    storage_key  TEXT        NOT NULL UNIQUE,
    filename     TEXT        NOT NULL,
    content_type TEXT        NOT NULL,
    size_bytes   INTEGER     NOT NULL CHECK (size_bytes > 0),
    status       TEXT        NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending', 'ready')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    confirmed_at TIMESTAMPTZ,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attachments_note_status_created
    ON attachments (note_id, status, created_at, id);

CREATE INDEX IF NOT EXISTS idx_attachments_owner_note
    ON attachments (owner_id, note_id);

CREATE INDEX IF NOT EXISTS idx_attachments_pending_created
    ON attachments (created_at)
    WHERE status = 'pending';
