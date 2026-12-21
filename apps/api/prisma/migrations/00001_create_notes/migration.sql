CREATE TABLE IF NOT EXISTS notes (
    id         UUID PRIMARY KEY,
    title      VARCHAR(120) NOT NULL,
    body       TEXT         NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notes_created_at ON notes (created_at, id);
