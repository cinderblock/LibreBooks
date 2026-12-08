//! The feedback database's schema, as an ordered list of migrations.
//!
//! Times are INTEGER Unix milliseconds (UTC), as in the auth database, so they
//! compare in SQL (`next_at <= now`). Source tokens are stored only as
//! SHA-256 hashes.
//!
//! Migrations only ever append. Never edit one that has shipped.

pub const MIGRATIONS: &[&str] = &[
    // 1: feedback, the forwarding outbox, and the sources a collector accepts.
    r"
-- One piece of feedback. Sent here (source IS NULL) or forwarded by another
-- server (source names its token; origin_id is its id there).
CREATE TABLE feedback (
    id            TEXT PRIMARY KEY,
    created_at    INTEGER NOT NULL,
    received_at   INTEGER NOT NULL,
    source        TEXT,
    origin_id     TEXT,
    author_id     TEXT,
    author_name   TEXT NOT NULL,
    company_id    TEXT,
    company_name  TEXT,
    comment       TEXT NOT NULL,
    context       TEXT NOT NULL,
    app_version   TEXT NOT NULL,
    screenshot    BLOB,
    resolved_at   INTEGER,
    resolved_by   TEXT,
    -- The release whose notes list this item's fix tag (its tag, 'v0.1.0').
    fixed_in      TEXT,
    CHECK ((source IS NULL) = (origin_id IS NULL)),
    UNIQUE (source, origin_id)
) STRICT;

CREATE INDEX feedback_author ON feedback (author_id, created_at);

-- Feedback sent here, waiting to go to the collector (sent_at IS NULL) or
-- gone. Every item sent here gets a row, so turning forwarding on later sends
-- what came before.
CREATE TABLE outbox (
    feedback_id  TEXT PRIMARY KEY REFERENCES feedback(id) ON DELETE CASCADE,
    attempts     INTEGER NOT NULL DEFAULT 0,
    next_at      INTEGER NOT NULL,
    last_error   TEXT,
    sent_at      INTEGER
) STRICT;

CREATE INDEX outbox_due ON outbox (next_at) WHERE sent_at IS NULL;

-- A server allowed to forward feedback here, by its token.
CREATE TABLE source (
    name          TEXT PRIMARY KEY,
    token_hash    BLOB NOT NULL UNIQUE,
    created_at    INTEGER NOT NULL,
    revoked_at    INTEGER,
    last_used_at  INTEGER,
    last_used_ip  TEXT
) STRICT;
",
];
