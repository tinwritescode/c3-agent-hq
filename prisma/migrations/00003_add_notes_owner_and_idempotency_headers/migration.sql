ALTER TABLE notes
    ADD COLUMN IF NOT EXISTS owner_id TEXT NOT NULL DEFAULT 'demo';

CREATE INDEX IF NOT EXISTS idx_notes_owner_created_at
    ON notes (owner_id, created_at, id);

ALTER TABLE idempotency_keys
    ADD COLUMN IF NOT EXISTS response_headers JSONB NOT NULL DEFAULT '{}'::jsonb;
