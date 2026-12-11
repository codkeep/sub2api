-- Opt-in recoverable OpenAI text settlement. The dedup ledger remains the
-- long-lived tombstone; remove a receipt only after post-commit cache reconciliation.
CREATE TABLE IF NOT EXISTS openai_settlement_outbox (
    event_id             VARCHAR(64) PRIMARY KEY,
    payload              JSONB NOT NULL,
    fingerprint          TEXT NOT NULL,
    received_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_at            TIMESTAMPTZ,
    invalidate_key        BOOLEAN NOT NULL DEFAULT FALSE,
    next_attempt_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    attempts              INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_openai_settlement_outbox_due
    ON openai_settlement_outbox (next_attempt_at, event_id);
